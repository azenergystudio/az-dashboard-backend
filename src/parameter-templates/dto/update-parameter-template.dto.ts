import { IsBoolean, IsOptional } from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { CreateParameterTemplateDto } from './create-parameter-template.dto';

export class UpdateParameterTemplateDto extends PartialType(
  CreateParameterTemplateDto,
) {
  /** Re-activate (true) or deactivate (false) without deleting. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  parameters?: never;
}
