import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { CreateDeviceDto } from './create-device.dto';

export class UpdateDeviceDto extends PartialType(CreateDeviceDto) {
  /** Re-activate (true) or deactivate (false) without deleting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
