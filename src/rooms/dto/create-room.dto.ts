import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
} from 'class-validator';

export class CreateRoomDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  roomNumber!: string;

  @IsString()
  floorId!: string;

  @IsOptional()
  @IsInt()
  modelId?: number;

  /** Floor area, m². */
  @IsOptional()
  @IsNumber()
  area?: number | null;

  /** Polygon in floor-plan image pixels: [{ x, y }, ...]. Send null to clear. */
  @IsOptional()
  @IsArray()
  polygon?: { x: number; y: number }[] | null;

  @IsOptional()
  @IsNumber()
  centerX?: number | null;

  @IsOptional()
  @IsNumber()
  centerY?: number | null;
}
