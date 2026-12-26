import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdatePredictedCategoryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;
}
