import { IsOptional, IsString } from 'class-validator';

import { ListQueryDto } from '../../common/dto/list-query.dto';

export class DeploymentQueryDto extends ListQueryDto {
  @IsOptional()
  @IsString()
  environment?: string;
}
