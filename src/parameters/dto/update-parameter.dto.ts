import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { CreateParameterDto } from './create-parameter.dto';

export class UpdateParameterDto extends PartialType(
  CreateParameterDto,
) {
  /** Re-activate (true) or deactivate (false) without deleting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}