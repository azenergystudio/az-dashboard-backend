import {
  IsDateString,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
} from 'class-validator';
import { AssetKind } from '../../generated/prisma/enums';

export class ReadingsQueryDto {
  @IsString()
  buildingId!: string;

  @IsEnum(AssetKind)
  entityType!: AssetKind;

  @IsString()
  entityId!: string;

  @IsOptional()
  @IsString()
  parameterId?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  /** live = LiveData table, predicted = PredictedData table. Omit for both. */
  @IsOptional()
  @IsIn(['live', 'predicted'])
  mode?: 'live' | 'predicted';

  /** desc = newest first (default asc). Use with `limit` and `to` to page backwards in time. */
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  /** Skip this many rows (simple paging inside a window). */
  @IsOptional()
  @IsString()
  offset?: string;
}

export class LatestValuesQueryDto {
  @IsString()
  buildingId!: string;

  @IsOptional()
  @IsEnum(AssetKind)
  entityType?: AssetKind;

  @IsOptional()
  @IsString()
  entityId?: string;

  @IsOptional()
  @IsString()
  parameterId?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  /** live = LiveData table, predicted = PredictedData table. Omit for both. */
  @IsOptional()
  @IsIn(['live', 'predicted'])
  mode?: 'live' | 'predicted';
}

/** Which dates and parameters an item has data for, split into live and predicted. */
export class DataRangeQueryDto {
  @IsString()
  buildingId!: string;

  @IsEnum(AssetKind)
  entityType!: AssetKind;

  @IsString()
  entityId!: string;
}

/** Time-bucketed averages for charts (works for minute-level live data over long periods). */
export class SeriesQueryDto {
  @IsString()
  buildingId!: string;

  @IsEnum(AssetKind)
  entityType!: AssetKind;

  @IsString()
  entityId!: string;

  @IsDateString()
  from!: string;

  @IsDateString()
  to!: string;

  /** Bucket size in seconds (60 … 2,678,400). */
  @IsString()
  bucketSeconds!: string;

  /** Comma-separated parameter ids (optional). */
  @IsOptional()
  @IsString()
  parameterIds?: string;

  @IsOptional()
  @IsIn(['live', 'predicted'])
  mode?: 'live' | 'predicted';
}

/** First / last date with data for a whole building (date pickers, year tabs). */
export class BuildingAvailabilityQueryDto {
  @IsString()
  buildingId!: string;
}
