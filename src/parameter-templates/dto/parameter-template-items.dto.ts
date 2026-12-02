import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ReplaceTemplateParameterDto {
  @IsString()
  @IsNotEmpty()
  parameterId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  displayOrder?: number;
}

export class ReplaceTemplateParametersDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReplaceTemplateParameterDto)
  parameters!: ReplaceTemplateParameterDto[];
}
