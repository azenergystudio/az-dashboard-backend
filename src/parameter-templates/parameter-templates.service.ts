import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';

import {
  AssetKind,
  Prisma,
} from '../generated/prisma/client';

import { CreateParameterTemplateDto } from './dto/create-parameter-template.dto';
import { UpdateParameterTemplateDto } from './dto/update-parameter-template.dto';
import { ParameterTemplateQueryDto } from './dto/parameter-template-query.dto';
import { ReplaceTemplateParametersDto } from './dto/parameter-template-items.dto';

import { buildPrismaQuery } from '../common/utils/prisma-query.util';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { prismaPaginate } from '../common/utils/prisma-pagination';

@Injectable()
export class ParameterTemplatesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Validate that all supplied parameters:
   * 1. exist
   * 2. are active
   * 3. are not duplicated
   */
  private async validateParameters(
    parameters: Array<{
      parameterId: string;
      displayOrder?: number;
    }>,
  ) {
    const parameterIds = parameters.map(
      (parameter) => parameter.parameterId,
    );

    const uniqueParameterIds = new Set(parameterIds);

    if (uniqueParameterIds.size !== parameterIds.length) {
      throw new BadRequestException(
        'Duplicate parameters are not allowed',
      );
    }

    if (!parameterIds.length) {
      return;
    }

    const foundParameters = await this.prisma.parameter.findMany({
      where: {
        id: {
          in: parameterIds,
        },
        isActive: true,
      },
      select: {
        id: true,
      },
    });

    const foundIds = new Set(
      foundParameters.map((parameter) => parameter.id),
    );

    const missingOrInactive = parameterIds.filter(
      (id) => !foundIds.has(id),
    );

    if (missingOrInactive.length) {
      throw new BadRequestException(
        `One or more parameters do not exist or are inactive: ${missingOrInactive.join(', ')}`,
      );
    }
  }

  /**
   * Return the Parameter template with its parameter assignments.
   */
  private readonly parameterInclude = {
    parameters: {
      orderBy: [
        {
          displayOrder: 'asc' as const,
        },
        {
          createdAt: 'asc' as const,
        },
      ],
      include: {
        parameter: true,
      },
    },
  };

  async create(dto: CreateParameterTemplateDto) {
    const existing = await this.prisma.parameterTemplate.findUnique({
      where: {
        name: dto.name,
      },
    });

    if (existing) {
      throw new ConflictException(
        `Parameter template with name "${dto.name}" already exists`,
      );
    }

    const parameters = dto.parameters ?? [];

    await this.validateParameters(parameters);

    const seqNo = await getNextSeqNo(
      this.prisma,
      'parameterTemplate',
    );

    return this.prisma.parameterTemplate.create({
      data: {
        seqNo,
        name: dto.name,
        description: dto.description,
        entityType: dto.entityType,

        parameters: {
          create: parameters.map((parameter) => ({
            parameterId: parameter.parameterId,
            displayOrder: parameter.displayOrder,
          })),
        },
      },
      include: this.parameterInclude,
    });
  }

  async findAll(query: ParameterTemplateQueryDto) {
    const prismaQuery = buildPrismaQuery(query, [
      'name',
      'description',
    ]);

    const where: Prisma.ParameterTemplateWhereInput = {
      ...(prismaQuery.where ?? {}),
    };

    if (query.entityType !== undefined) {
      where.entityType = query.entityType;
    }

    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }

    return prismaPaginate(
      this.prisma,
      this.prisma.parameterTemplate,
      {
        ...prismaQuery,
        where,
        include: this.parameterInclude,
      },
    );
  }

  async findOne(id: string) {
    const parameterTemplate =
      await this.prisma.parameterTemplate.findUnique({
        where: {
          id,
        },
        include: this.parameterInclude,
      });

    if (!parameterTemplate) {
      throw new NotFoundException(
        `Parameter template with ID "${id}" not found`,
      );
    }

    return parameterTemplate;
  }

  async update(
    id: string,
    dto: UpdateParameterTemplateDto,
  ) {
    const existing =
      await this.prisma.parameterTemplate.findUnique({
        where: {
          id,
        },
      });

    if (!existing) {
      throw new NotFoundException(
        `Parameter template with ID "${id}" not found`,
      );
    }

    if (dto.name && dto.name !== existing.name) {
      const duplicate =
        await this.prisma.parameterTemplate.findUnique({
          where: {
            name: dto.name,
          },
        });

      if (duplicate) {
        throw new ConflictException(
          `Parameter template with name "${dto.name}" already exists`,
        );
      }
    }

    const data: Prisma.ParameterTemplateUpdateInput = {};

    if (dto.name !== undefined) {
      data.name = dto.name;
    }

    if (dto.description !== undefined) {
      data.description = dto.description;
    }

    if (dto.entityType !== undefined) {
      data.entityType = dto.entityType;
    }

    if (dto.isActive !== undefined) {
      data.isActive = dto.isActive;
    }

    return this.prisma.parameterTemplate.update({
      where: {
        id,
      },
      data,
      include: this.parameterInclude,
    });
  }

  async replaceParameters(
    id: string,
    dto: ReplaceTemplateParametersDto,
  ) {
    const parameterTemplate =
      await this.prisma.parameterTemplate.findUnique({
        where: {
          id,
        },
      });

    if (!parameterTemplate) {
      throw new NotFoundException(
        `Parameter template with ID "${id}" not found`,
      );
    }

    await this.validateParameters(dto.parameters);

    await this.prisma.$transaction(async (tx) => {
      await tx.parameterTemplateItem.deleteMany({
        where: {
          templateId: id,
        },
      });

      if (dto.parameters.length) {
        await tx.parameterTemplateItem.createMany({
          data: dto.parameters.map((parameter) => ({
            templateId: id,
            parameterId: parameter.parameterId,
            displayOrder: parameter.displayOrder,
          })),
        });
      }
    });

    return this.findOne(id);
  }

  /** Deactivate (default) or delete permanently. Devices keep their parameters either way. */
  async remove(id: string, permanent = false) {
    const existing =
      await this.prisma.parameterTemplate.findUnique({
        where: {
          id,
        },
      });

    if (!existing) {
      throw new NotFoundException(
        `Parameter template with ID "${id}" not found`,
      );
    }

    if (permanent) return this.prisma.parameterTemplate.delete({ where: { id } }).then(() => ({ id, deleted: true }));

    return this.prisma.parameterTemplate.update({
      where: {
        id,
      },
      data: {
        isActive: false,
      },
      include: this.parameterInclude,
    });
  }
}