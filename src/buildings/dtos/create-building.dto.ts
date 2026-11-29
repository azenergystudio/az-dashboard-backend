import { IsNotEmpty, IsNumber, IsOptional, IsString } from 'class-validator';

export class CreateBuildingDto {
  /**
   * Super admin only. Organization admins never send this: their organization
   * is taken from their account and any value here is ignored.
   */
  @IsOptional()
  @IsString()
  organizationId?: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  buildingType?: string;

  @IsOptional()
  @IsNumber()
  grossFloorArea?: number;

  @IsOptional()
  @IsNumber()
  netFloorArea?: number;

  @IsOptional()
  @IsNumber()
  latitude?: number;

  @IsOptional()
  @IsNumber()
  longitude?: number;

  @IsOptional()
  @IsString()
  timezone?: string;
}
