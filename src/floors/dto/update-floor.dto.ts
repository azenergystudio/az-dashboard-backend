import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { CreateFloorDto } from './create-floor.dto';

export class UpdateFloorDto extends PartialType(CreateFloorDto) {
  /** Re-activate (true) or deactivate (false) without deleting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
