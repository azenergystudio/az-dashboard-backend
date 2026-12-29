import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class CreateLightingInstallationDto {
  /** Lighting type (fitting) from Lighting types. */
  @IsString()
  @IsNotEmpty()
  lightingId!: string;

  /** Room it is installed in. Leave out to use the building's MISC room (buildingId needed then). */
  @IsOptional()
  @IsString()
  roomId?: string;

  @IsOptional()
  @IsString()
  buildingId?: string;

  /** Own tag, e.g. "L1-C.0.01" (default: fitting tag + room number). */
  @IsOptional()
  @IsString()
  tag?: string;

  @IsOptional()
  @IsString()
  name?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity = 1;

  /** Other rooms this lighting serves. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  connectedRoomIds?: string[];
}
