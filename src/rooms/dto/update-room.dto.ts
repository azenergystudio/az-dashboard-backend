import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from "@nestjs/mapped-types";
import { CreateRoomDto } from "./create-room.dto";

export class UpdateRoomDto
  extends PartialType(CreateRoomDto) {
  /** Re-activate (true) or deactivate (false) without deleting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}