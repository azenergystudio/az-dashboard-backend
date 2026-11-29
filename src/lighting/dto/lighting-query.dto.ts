import { IsOptional, IsString } from 'class-validator';
import { ListQueryDto } from '../../common/dto/list-query.dto';

export class LightingQueryDto extends ListQueryDto {
  @IsOptional()
  @IsString()
  manufacturer?: string;
}
