import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { DataSource, AssetKind } from '../../generated/prisma/enums';

export class ReadingItemDto {
  @IsEnum(AssetKind)
  entityType!: AssetKind;

  @IsOptional()
  @IsString()
  deviceId?: string;

  @IsOptional()
  @IsString()
  equipmentId?: string;

  @IsString()
  parameterId!: string;

  @IsDateString()
  recordedAt!: string;

  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  value!: number;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  quality?: string;
}

export class CreateReadingsDto {
  @IsString()
  buildingId!: string;

  @IsOptional()
  @IsEnum(DataSource)
  source?: DataSource;

  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => ReadingItemDto)
  readings!: ReadingItemDto[];
}

export class ImportReadingsCsvDto {
  @IsString()
  buildingId!: string;

  @IsString()
  csv!: string;
}
