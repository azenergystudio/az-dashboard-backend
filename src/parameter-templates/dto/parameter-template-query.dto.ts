import { IsEnum, IsOptional } from 'class-validator';
import { AssetKind } from '../../generated/prisma/client';
import { ListQueryDto } from '../../common/dto/list-query.dto';

export class ParameterTemplateQueryDto extends ListQueryDto {
  @IsOptional()
  @IsEnum(AssetKind)
  entityType?: AssetKind;
}
