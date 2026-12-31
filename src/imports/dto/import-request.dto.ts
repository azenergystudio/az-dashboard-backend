import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
} from 'class-validator';

import { IMPORT_SCOPES } from '../import-columns';

export class ImportRequestDto {
  /**
   * hierarchy  — one file covering organization → building → floor → room → device/equipment
   *              (any depth; missing parents are created).
   * buildings | floors | rooms | devices | equipment | organizations
   *            — page-level import: only that level is created, parents must exist.
   */
  @IsIn(IMPORT_SCOPES as unknown as string[])
  scope!: string;

  /** Super admin: organization to import into when rows have no organization column. */
  @IsOptional()
  @IsString()
  organizationId?: string;

  /** Default building for rows without a building_name column. */
  @IsOptional()
  @IsString()
  buildingId?: string;

  /** Default floor for rows without floor columns. */
  @IsOptional()
  @IsString()
  floorId?: string;

  /**
   * Hierarchy: what to do with floors / rooms that already exist, by clash key
   * ("floor:<id>" / "room:<id>" from the preview): merge (default), keep or replace.
   */
  @IsOptional()
  @IsObject()
  conflicts?: Record<string, 'merge' | 'keep' | 'replace'>;

  /** Parsed CSV rows: header → cell text. */
  @IsArray()
  @ArrayMaxSize(20000)
  @IsObject({ each: true })
  rows!: Record<string, unknown>[];
}
