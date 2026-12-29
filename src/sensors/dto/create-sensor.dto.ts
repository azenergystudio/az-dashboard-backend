import { IsArray, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateSensorDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  tag!: string;

  @IsString()
  @IsNotEmpty()
  type!: string;

  /** °C, %, ppm, lux, yes/no … */
  @IsString()
  @IsNotEmpty()
  unit!: string;

  /** Room it is installed in. Leave out to use the building's MISC room (buildingId needed then). */
  @IsOptional()
  @IsString()
  roomId?: string;

  @IsOptional()
  @IsString()
  buildingId?: string;

  /** Other rooms the sensor serves / covers. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  connectedRoomIds?: string[];
}
