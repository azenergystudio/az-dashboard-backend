import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class LiveImportColumnDto {
  /** Device or equipment tag (row above the header). Empty when the header is a BMS point name. */
  @IsOptional()
  @IsString()
  entity?: string;

  /** Parameter, e.g. "Electric Power (kW)", or a point name. */
  @IsString()
  parameter!: string;

  @IsOptional()
  @IsString()
  unit?: string;

  @IsArray()
  values!: (number | null)[];
}

/** Same layout as a predicted-data upload: timestamps + one column per item/parameter. */
export class LiveImportDto {
  @IsString()
  buildingId!: string;

  /** Continue an import started by an earlier part of the same file. */
  @IsOptional()
  @IsString()
  batchId?: string;

  @IsOptional()
  @IsString()
  fileName?: string;

  /** Length of one row of the file (e.g. 3600 for hourly, 900 for 15-minute data). */
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(86400)
  intervalSeconds?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200_000)
  @IsString({ each: true })
  timestamps!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => LiveImportColumnDto)
  columns!: LiveImportColumnDto[];
}

export class LiveResolveDto {
  @IsIn(['KEEP_LIVE', 'USE_CSV'])
  decision!: 'KEEP_LIVE' | 'USE_CSV';

  /** Decide these conflicts only. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  conflictIds?: string[];

  /** Or every open conflict in a time range / of one item / parameter (none = all open). */
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsString() entityId?: string;
  @IsOptional() @IsString() parameterId?: string;
}
