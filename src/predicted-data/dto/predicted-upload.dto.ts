import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  ValidateNested,
  IsInt,
  Min,
} from 'class-validator';

export const PREDICTED_KINDS = ['ASSET', 'ENERGY', 'WEATHER'] as const;
export const PREDICTED_MODES = ['NEW', 'UPDATE', 'REPLACE'] as const;
/**
 * What row 1 of an ASSET upload names. ASSET: equipment / device tags or room
 * numbers. SENSOR: sensor tags (a device with the same tag is used or made).
 * LIGHTING: room numbers or "<lighting tag>@<room>" (an "LT-…" device is used or made).
 */
/** ASSET = HVAC equipment / devices / rooms; OTHER_EQUIPMENT = only Other equipment. */
export const PREDICTED_TARGETS = ['ASSET', 'OTHER_EQUIPMENT', 'SENSOR', 'LIGHTING'] as const;

export class PredictedColumnDto {
  /**
   * ASSET: equipment tag, device tag or room number (room → its meter device).
   * ENERGY / WEATHER: ignored.
   */
  @IsOptional()
  @IsString()
  entity?: string;

  /** Parameter (ASSET / WEATHER) or end use (ENERGY), e.g. "Supply Fan Power". */
  @IsString()
  parameter!: string;

  @IsOptional()
  @IsString()
  unit?: string;

  /**
   * One value per timestamp; null = no value. A check (preview) of a big file
   * may send an empty list plus `count` instead, to keep the request small.
   */
  @IsArray()
  values!: (number | null)[];

  /** Preview only: number of values in this column when `values` is sent empty. */
  @IsOptional()
  @IsInt()
  @Min(0)
  count?: number;
}

export class PredictedUploadDto {
  @IsString()
  buildingId!: string;

  @IsIn(PREDICTED_KINDS as unknown as string[])
  kind!: (typeof PREDICTED_KINDS)[number];

  /**
   * NEW     – add data; refused if predicted data already exists for the same items and period.
   * UPDATE  – replace existing values for the same items within the uploaded period, keep the rest.
   * REPLACE – delete ALL predicted data of this kind for the building, then insert.
   */
  @IsIn(PREDICTED_MODES as unknown as string[])
  mode!: (typeof PREDICTED_MODES)[number];

  /** Legacy (ENERGY): BASELINE = "Reference" category, PROPOSED = "Baseline". Use categoryId / categoryName instead. */
  @IsOptional()
  @IsIn(['BASELINE', 'PROPOSED'])
  scenarioType?: 'BASELINE' | 'PROPOSED';

  /** Predicted-data category: an existing category of the building … */
  @IsOptional()
  @IsString()
  categoryId?: string;

  /** … or a name (found by name, created when new), e.g. "ECM1". Neither = Baseline. */
  @IsOptional()
  @IsString()
  categoryName?: string;

  /** Description shown with this category's data (saved on the category). */
  @IsOptional()
  @IsString()
  categoryDescription?: string;

  @IsOptional()
  @IsString()
  fileName?: string;

  @IsOptional()
  @IsString()
  sheetName?: string;

  /** ISO timestamps, one per row of the sheet. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500_000)
  @IsString({ each: true })
  timestamps!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => PredictedColumnDto)
  columns!: PredictedColumnDto[];

  /**
   * Large files are sent in parts. Only the last part of a sheet sets this to
   * true (default), which refreshes the latest values and item ↔ parameter
   * links once instead of after every part.
   */
  @IsOptional()
  @IsBoolean()
  finalize?: boolean;

  /** Create parameters / end uses that do not exist yet (default true). */
  @IsOptional()
  @IsBoolean()
  createMissingParameters?: boolean;

  /** Room-number columns without a device: create an "EM-<room>" energy meter (default true). */
  @IsOptional()
  @IsBoolean()
  createMissingMeters?: boolean;

  /** ASSET only: what the tags in row 1 are (default ASSET). */
  @IsOptional()
  @IsIn(PREDICTED_TARGETS)
  target?: (typeof PREDICTED_TARGETS)[number];
}

export class PredictedDeleteDto {
  @IsString()
  buildingId!: string;

  /** ASSET only: delete equipment / device (default), sensor or lighting data. */
  @IsOptional()
  @IsIn(PREDICTED_TARGETS)
  target?: (typeof PREDICTED_TARGETS)[number];

  @IsIn(PREDICTED_KINDS as unknown as string[])
  kind!: (typeof PREDICTED_KINDS)[number];

  @IsOptional()
  @IsIn(['BASELINE', 'PROPOSED'])
  scenarioType?: 'BASELINE' | 'PROPOSED';

  /** Delete only this category's data (default Baseline). */
  @IsOptional()
  @IsString()
  categoryId?: string;
}
