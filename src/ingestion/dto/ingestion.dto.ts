import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * One live value. Identify WHAT was measured in any of these ways:
 *   • point      – the point name configured on the item's parameter (preferred for BMS feeds)
 *   • deviceId / deviceTag / equipmentId / equipmentTag + parameter / parameterId
 */
export class LiveReadingDto {
  @IsOptional() @IsString() @MaxLength(200) point?: string;
  @IsOptional() @IsString() deviceId?: string;
  @IsOptional() @IsString() @MaxLength(120) deviceTag?: string;
  @IsOptional() @IsString() equipmentId?: string;
  @IsOptional() @IsString() @MaxLength(120) equipmentTag?: string;
  @IsOptional() @IsString() @MaxLength(200) parameter?: string;
  @IsOptional() @IsString() parameterId?: string;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  value!: number;

  /** ISO time of the measurement; defaults to the time the batch is received. */
  @IsOptional() @IsDateString() recordedAt?: string;
  @IsOptional() @IsString() @MaxLength(20) quality?: string;
  /** Energy end-use tag (Lighting, Cooling, …). Stored on the item's parameter mapping. */
  @IsOptional() @IsString() @MaxLength(120) endUse?: string;
}

export class LiveIngestDto {
  /** Required when the key is valid for the whole organization and tags repeat across buildings. */
  @IsOptional() @IsString() buildingId?: string;

  @IsOptional() @IsIn(['API', 'DIGITAL_TWIN']) source?: 'API' | 'DIGITAL_TWIN';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => LiveReadingDto)
  readings!: LiveReadingDto[];
}

export class CreateIngestionKeyDto {
  @IsString() @MaxLength(120) name!: string;
  @IsOptional() @IsString() organizationId?: string;
  @IsOptional() @IsString() buildingId?: string;
}

export class IngestionKeyQueryDto {
  @IsOptional() @IsString() organizationId?: string;
}
