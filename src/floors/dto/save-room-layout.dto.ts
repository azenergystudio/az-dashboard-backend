import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class LayoutPointDto {
  @IsNumber()
  x!: number;

  @IsNumber()
  y!: number;
}

export class LayoutRoomDto {
  /** Existing room to update. Omit to create a new room on this floor. */
  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  @MaxLength(120)
  name!: string;

  /** Required for new rooms (generated when omitted). */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  roomNumber?: string;

  /** Boundary in floor-plan image pixels. */
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => LayoutPointDto)
  polygon!: LayoutPointDto[];
}

export class SaveRoomLayoutDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => LayoutRoomDto)
  rooms!: LayoutRoomDto[];

  /** Existing rooms whose boundary should be removed from the plan. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  clearRoomIds?: string[];
}
