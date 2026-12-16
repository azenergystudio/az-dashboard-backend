import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SetRoomsDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  roomIds!: string[];
}

export class SetDevicesDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  deviceIds!: string[];
}

export class AssetParameterItemDto {
  @IsString()
  parameterId!: string;

  /** Existing end use … */
  @IsOptional()
  @IsString()
  endUseId?: string | null;

  /** … or a new end-use tag by name (created when missing). */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  endUseName?: string;

  @IsOptional()
  @IsBoolean()
  isEnergyMeter?: boolean;

  /** Point / tag name used by the live feed. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  pointName?: string | null;

  /** Meter (device) that measures this value, e.g. FCU fan power ← PMU-Q0. */
  @IsOptional()
  @IsString()
  sourceDeviceId?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  displayOrder?: number;
}

export class SetAssetParametersDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => AssetParameterItemDto)
  items!: AssetParameterItemDto[];
}

export class MappingQueryDto {
  @IsOptional() @IsString() equipmentId?: string;
  @IsOptional() @IsString() deviceId?: string;
  @IsOptional() @IsString() roomId?: string;
  @IsOptional() @IsString() buildingId?: string;
}

export class CreateEquipmentDeviceDto {
  @IsString() equipmentId!: string;
  @IsString() deviceId!: string;
}

export class CreateEquipmentRoomDto {
  @IsString() equipmentId!: string;
  @IsString() roomId!: string;
}
