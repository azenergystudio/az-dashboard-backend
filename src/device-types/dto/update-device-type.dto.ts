import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from "@nestjs/mapped-types";
import { CreateDeviceTypeDto } from "./create-device-type.dto";

export class UpdateDeviceTypeDto extends PartialType(CreateDeviceTypeDto) {
  /** Re-activate (true) or deactivate (false) without deleting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;


}