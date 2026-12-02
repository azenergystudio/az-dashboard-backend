import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { CreateLightingDto } from './create-lighting.dto';

export class UpdateLightingDto extends PartialType(CreateLightingDto) {
  /** Re-activate (true) or deactivate (false) without deleting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
