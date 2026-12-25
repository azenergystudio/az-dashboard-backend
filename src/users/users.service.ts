import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SupportAccessService,
  supportLockedError,
} from '../support/support-access.service';
import * as bcrypt from 'bcrypt';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { buildPrismaQuery } from '../common/utils/prisma-query.util';
import { paginate } from '../common/utils/pagination.util';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { ROLE_NAMES, isSuperAdmin } from 'src/tenancy/tenancy.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateUserStatusDto } from './dto/update-user-status.dto';
import { QueryUsersDto } from './dto/query-user.dto';

const userInclude = {
  role: true,
  organization: true,
  permissions: { include: { permission: true } },
  buildings: { select: { buildingId: true } },
} as const;

/**
 * Roles an organization admin may assign.
 * To let organization admins create other organization admins later,
 * uncomment the second entry (the UI reads the same list from GET /roles).
 */
export const ORG_ADMIN_ASSIGNABLE_ROLES: string[] = [
  ROLE_NAMES.USER,
  // ROLE_NAMES.ORGANIZATION_ADMIN,
];

@Injectable()
export class UsersService {
  private readonly bcryptRounds: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly supportAccess: SupportAccessService,
  ) {
    this.bcryptRounds = Number(
      this.configService.get<string>('BCRYPT_ROUNDS') ?? 12,
    );
  }

  /** Internal (includes the password hash). Never return directly from an API. */
  async findByEmail(email: string) {
    return this.prisma.user.findUnique({
      where: { email: email.trim().toLowerCase() },
      include: userInclude,
    });
  }

  /** Internal (includes the password hash). Never return directly from an API. */
  async findById(id: string) {
    return this.prisma.user.findUnique({ where: { id }, include: userInclude });
  }

  private readonly safeUserSelect = {
    id: true,
    seqNo: true,
    name: true,
    email: true,
    roleId: true,
    organizationId: true,
    isActive: true,
    supportControl: true,
    createdAt: true,
    updatedAt: true,
    role: {
      select: { id: true, name: true, description: true, isActive: true },
    },
    organization: {
      select: { id: true, name: true, slug: true, isActive: true, databaseMode: true },
    },
    permissions: { include: { permission: true } },
    buildings: { select: { building: { select: { id: true, name: true } } } },
  } as const;

  /**
   * Building access for USER accounts. Only buildings of the user's own
   * organization can be given; organization admins and super admins have no
   * per-building list (they see every building of their organization).
   */
  private async setBuildings(userId: string, roleName: string, organizationId: string | null, buildingIds: string[] | undefined) {
    if (roleName !== ROLE_NAMES.USER) {
      await this.prisma.userBuilding.deleteMany({ where: { userId } });
      return;
    }
    // Not given = every building of the organization (the default for new users).
    if (buildingIds === undefined) {
      const existing = await this.prisma.userBuilding.count({ where: { userId } });
      if (existing) return;
      buildingIds = (await this.prisma.building.findMany({ where: { organizationId: organizationId ?? '__none__' }, select: { id: true } })).map((b) => b.id);
    }
    const ids = [...new Set(buildingIds.filter(Boolean))];
    const valid = ids.length
      ? await this.prisma.building.findMany({ where: { id: { in: ids }, organizationId: organizationId ?? '__none__' }, select: { id: true } })
      : [];
    if (valid.length !== ids.length)
      throw new BadRequestException('Some selected buildings do not belong to this user\'s organization.');
    await this.prisma.$transaction([
      this.prisma.userBuilding.deleteMany({ where: { userId } }),
      this.prisma.userBuilding.createMany({ data: ids.map((buildingId) => ({ userId, buildingId })) }),
    ]);
  }

  private async getRole(roleId: string) {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { id: true, name: true, isActive: true },
    });
    if (!role)
      throw new BadRequestException('The specified role does not exist');
    if (!role.isActive)
      throw new BadRequestException('The specified role is inactive');
    return role;
  }

  private async getRoleByName(name: string) {
    const role = await this.prisma.role.findUnique({
      where: { name },
      select: { id: true, name: true, isActive: true },
    });
    if (!role || !role.isActive)
      throw new BadRequestException(`Role ${name} is not available`);
    return role;
  }

  private async validateOrganization(organizationId: string) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, isActive: true },
    });
    if (!organization)
      throw new BadRequestException(
        'The specified organization does not exist',
      );
    if (!organization.isActive)
      throw new BadRequestException('The specified organization is inactive');
  }

  /**
   * Resolves role + organization according to who is acting.
   * - Super admin: SUPER_ADMIN -> no organization; any other role -> organization required.
   * - Organization admin: role limited to ORG_ADMIN_ASSIGNABLE_ROLES, own organization.
   */
  private async resolveRoleAndOrganization(
    currentUser: AuthenticatedUser,
    requestedRoleId: string | undefined,
    requestedOrganizationId: string | null | undefined,
  ) {
    if (isSuperAdmin(currentUser)) {
      if (!requestedRoleId) throw new BadRequestException('Select a role.');
      const role = await this.getRole(requestedRoleId);

      if (role.name === ROLE_NAMES.SUPER_ADMIN) {
        return { role, organizationId: null };
      }

      if (!requestedOrganizationId) {
        throw new BadRequestException(
          'An organization is required for organization admins and users.',
        );
      }
      await this.validateOrganization(requestedOrganizationId);
      return { role, organizationId: requestedOrganizationId };
    }

    if (currentUser.roleName === ROLE_NAMES.ORGANIZATION_ADMIN) {
      if (!currentUser.organizationId)
        throw new ForbiddenException(
          'You are not assigned to any organization',
        );

      const role = requestedRoleId
        ? await this.getRole(requestedRoleId)
        : await this.getRoleByName(ROLE_NAMES.USER);
      if (!ORG_ADMIN_ASSIGNABLE_ROLES.includes(role.name)) {
        throw new ForbiddenException(
          'You can only create users with the User role.',
        );
      }
      return { role, organizationId: currentUser.organizationId };
    }

    throw new ForbiddenException('You are not allowed to manage users');
  }

  /** Throws unless the acting user may manage the target user. */
  private async assertCanManage(
    currentUser: AuthenticatedUser,
    targetId: string,
  ) {
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: {
        id: true,
        organizationId: true,
        role: { select: { name: true } },
      },
    });
    if (!target)
      throw new NotFoundException(`User with ID "${targetId}" not found`);
    if (isSuperAdmin(currentUser)) {
      if (
        target.organizationId &&
        currentUser.lockedOrganizationIds?.includes(target.organizationId)
      )
        throw supportLockedError();
      return target;
    }

    if (
      currentUser.roleName !== ROLE_NAMES.ORGANIZATION_ADMIN ||
      !currentUser.organizationId ||
      target.organizationId !== currentUser.organizationId
    ) {
      throw new NotFoundException(`User with ID "${targetId}" not found`);
    }
    if (target.role.name === ROLE_NAMES.SUPER_ADMIN) {
      throw new ForbiddenException('You cannot manage this user');
    }
    return target;
  }

  async create(dto: CreateUserDto, currentUser: AuthenticatedUser) {
    const email = dto.email.trim().toLowerCase();
    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existingUser)
      throw new ConflictException(
        `A user with email "${email}" already exists`,
      );

    const { role, organizationId } = await this.resolveRoleAndOrganization(
      currentUser,
      dto.roleId,
      dto.organizationId,
    );
    const hashedPassword = await bcrypt.hash(dto.password, this.bcryptRounds);
    const seqNo = await getNextSeqNo(this.prisma, 'user');

    try {
      const created = await this.prisma.user.create({
        data: {
          seqNo,
          name: dto.name.trim(),
          email,
          password: hashedPassword,
          roleId: role.id,
          organizationId,
          // Support control: only a super admin can give it, and only to organization admins.
          supportControl:
            isSuperAdmin(currentUser) &&
            role.name === ROLE_NAMES.ORGANIZATION_ADMIN &&
            dto.supportControl === true,
        },
        select: { id: true },
      });
      await this.setBuildings(created.id, role.name, organizationId ?? null, dto.buildingIds);
      return await this.prisma.user.findUniqueOrThrow({ where: { id: created.id }, select: this.safeUserSelect });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `A user with email "${email}" already exists`,
        );
      }
      throw error;
    }
  }

  async findAll(query: QueryUsersDto, currentUser: AuthenticatedUser) {
    const prismaQuery = buildPrismaQuery(query, ['name', 'email']);
    const where: Prisma.UserWhereInput = { ...(prismaQuery.where ?? {}) };

    if (isSuperAdmin(currentUser)) {
      const organizationId =
        query.organizationId ?? currentUser.selectedOrganizationId ?? undefined;
      const locked = currentUser.lockedOrganizationIds ?? [];
      if (organizationId && locked.includes(organizationId))
        throw supportLockedError();
      if (organizationId) where.organizationId = organizationId;
      // Organizations with support access off are hidden (super admins themselves stay visible).
      else if (locked.length)
        where.OR = [
          { organizationId: null },
          { organizationId: { notIn: locked } },
        ];
    } else if (
      currentUser.roleName === ROLE_NAMES.ORGANIZATION_ADMIN &&
      currentUser.organizationId
    ) {
      where.organizationId = currentUser.organizationId;
      where.role = { name: { not: ROLE_NAMES.SUPER_ADMIN } };
    } else {
      throw new ForbiddenException(
        'You do not have permission to access user management',
      );
    }

    if (query.roleId) where.roleId = query.roleId;
    if (query.isActive !== undefined) where.isActive = query.isActive;

    const [users, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        ...prismaQuery,
        where,
        select: this.safeUserSelect,
      }),
      this.prisma.user.count({ where }),
    ]);
    return paginate(users, total, query.page, query.limit);
  }

  async findOne(id: string, currentUser: AuthenticatedUser) {
    await this.assertCanManage(currentUser, id);
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: this.safeUserSelect,
    });
    if (!user) throw new NotFoundException(`User with ID "${id}" not found`);
    return user;
  }

  async update(id: string, dto: UpdateUserDto, currentUser: AuthenticatedUser) {
    const target = await this.assertCanManage(currentUser, id);
    const data: Prisma.UserUncheckedUpdateInput = {};

    if (dto.name !== undefined) data.name = dto.name.trim();

    if (dto.supportControl !== undefined) {
      if (!isSuperAdmin(currentUser))
        throw new ForbiddenException(
          'Only a super admin can change support control.',
        );
      const current = await this.prisma.user.findUniqueOrThrow({
        where: { id },
        select: { supportControl: true, organizationId: true },
      });
      if (
        current.supportControl &&
        !dto.supportControl &&
        current.organizationId
      ) {
        const status = await this.supportAccess.status(current.organizationId);
        if (!status.open) {
          throw new ForbiddenException(
            'Support control can only be removed while the organization has support access switched on. Ask the organization admin to switch it on first.',
          );
        }
      }
      data.supportControl = dto.supportControl;
    }

    if (dto.email !== undefined) {
      const email = dto.email.trim().toLowerCase();
      const duplicate = await this.prisma.user.findUnique({
        where: { email },
        select: { id: true },
      });
      if (duplicate && duplicate.id !== id)
        throw new ConflictException(
          `A user with email "${email}" already exists`,
        );
      data.email = email;
    }

    if (dto.password)
      data.password = await bcrypt.hash(dto.password, this.bcryptRounds);

    // Role / organization changes.
    //  - Super admin: any role, any organization.
    //  - Organization admin: may promote a User to Organization admin in their
    //    own organization, but never demote an Organization admin to User.
    let newRoleName: string | null = null;
    if (dto.roleId !== undefined || dto.organizationId !== undefined) {
      const current = await this.prisma.user.findUniqueOrThrow({
        where: { id },
        select: { roleId: true, role: { select: { name: true } } },
      });
      if (isSuperAdmin(currentUser)) {
        const roleId = dto.roleId ?? current.roleId;
        const organizationId =
          dto.organizationId !== undefined
            ? dto.organizationId
            : target.organizationId;
        const resolved = await this.resolveRoleAndOrganization(
          currentUser,
          roleId,
          organizationId,
        );
        data.roleId = resolved.role.id;
        data.organizationId = resolved.organizationId;
        newRoleName = resolved.role.name;
      } else {
        if (
          dto.organizationId !== undefined &&
          dto.organizationId !== target.organizationId
        ) {
          throw new ForbiddenException(
            'Only a super admin can move a user to another organization.',
          );
        }
        if (dto.roleId !== undefined && dto.roleId !== current.roleId) {
          const role = await this.getRole(dto.roleId);
          if (current.role.name === ROLE_NAMES.ORGANIZATION_ADMIN) {
            throw new ForbiddenException(
              'An organization admin cannot be changed back to a user. Ask a super admin.',
            );
          }
          if (role.name !== ROLE_NAMES.ORGANIZATION_ADMIN) {
            throw new ForbiddenException(
              'You can only promote a user to organization admin.',
            );
          }
          data.roleId = role.id;
          newRoleName = role.name;
        }
      }
    }

    try {
      let updated = await this.prisma.user.update({
        where: { id },
        data,
        select: this.safeUserSelect,
      });
      this.supportAccess.invalidate();
      // A new password signs the person out everywhere.
      if (dto.password) await this.prisma.userSession.deleteMany({ where: { userId: id } });
      if (dto.buildingIds !== undefined || newRoleName) {
        await this.setBuildings(id, updated.role.name, updated.organizationId, dto.buildingIds);
        updated = await this.prisma.user.findUniqueOrThrow({ where: { id }, select: this.safeUserSelect });
      }
      // Users and super admins have no individual permissions: users get the
      // read permissions of their role, super admins get everything.
      if (newRoleName && newRoleName !== ROLE_NAMES.ORGANIZATION_ADMIN) {
        await this.prisma.userPermission.deleteMany({ where: { userId: id } });
        await this.prisma.user.update({
          where: { id },
          data: { supportControl: false },
        });
      }
      return updated;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('A user with this email already exists');
      }
      throw error;
    }
  }

  async updateStatus(
    id: string,
    dto: UpdateUserStatusDto,
    currentUser: AuthenticatedUser,
  ) {
    if (id === currentUser.id && dto.isActive === false) {
      throw new BadRequestException('You cannot deactivate your own account.');
    }
    await this.assertCanManage(currentUser, id);
    return this.prisma.user.update({
      where: { id },
      data: { isActive: dto.isActive },
      select: this.safeUserSelect,
    });
  }

  /**
   * Deactivate (default) or, with permanent = true, delete the record and
   * everything that depends on it. A permanent delete cannot be undone.
   */
  async remove(id: string, currentUser: AuthenticatedUser, permanent = false) {
    if (id === currentUser.id)
      throw new BadRequestException('You cannot delete your own account.');
    await this.assertCanManage(currentUser, id);
    if (permanent)
      return this.prisma.user
        .delete({ where: { id } })
        .then(() => ({ id, deleted: true }));
    return this.prisma.user.update({
      where: { id },
      data: { isActive: false },
      select: this.safeUserSelect,
    });
  }
}
