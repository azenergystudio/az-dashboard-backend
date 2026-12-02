import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class SetSupportAccessDto {
  @IsBoolean()
  enabled!: boolean;

  /** Close automatically after this many hours (empty = until switched off). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24 * 30)
  hours?: number;
}

export class ActivityQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit = 50;
  /** ISO date/time. */
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() organizationId?: string;
  @IsOptional() @IsString() userId?: string;
  /** Matches who (email / name), the address or the record id. */
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsIn(['true', 'false']) success?: 'true' | 'false';
  @IsOptional()
  @IsIn(['POST', 'PUT', 'PATCH', 'DELETE', 'GET'])
  method?: string;
  @IsOptional() @IsString() resource?: string;
  @IsOptional() @IsIn(['asc', 'desc']) order?: 'asc' | 'desc';
}
