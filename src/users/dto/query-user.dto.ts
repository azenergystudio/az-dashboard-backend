import { IsOptional, IsString } from 'class-validator';

import { ListQueryDto } from '../../common/dto/list-query.dto';

export class QueryUsersDto extends ListQueryDto {
  @IsOptional()
  @IsString()
  roleId?: string;
}
