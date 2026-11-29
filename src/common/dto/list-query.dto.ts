import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

import { SortOrder } from '../enums/sort-order.enum';
import { ToBoolean } from '../decorators/to-boolean.decorator';

export class ListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit = 20;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  sortBy = 'createdAt';

  @IsOptional()
  @IsEnum(SortOrder)
  order: SortOrder = SortOrder.DESC;

  // ---- Hierarchy filters (honoured by entity list endpoints) -------------
  // organizationId is only applied for super admins; other roles are always
  // scoped to their own organization by TenancyService.

  @IsOptional()
  @IsString()
  organizationId?: string;

  @IsOptional()
  @IsString()
  buildingId?: string;

  @IsOptional()
  @IsString()
  floorId?: string;

  @IsOptional()
  @IsString()
  roomId?: string;

  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  isActive?: boolean;

  /**
   * Devices / equipment: with roomId or floorId, also return items that are
   * physically elsewhere but mapped (connected) to that room or floor.
   */
  @IsOptional()
  @ToBoolean()
  @IsBoolean()
  includeMapped?: boolean;
}
