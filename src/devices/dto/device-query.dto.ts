import { IsOptional, IsString } from 'class-validator';
import { ListQueryDto } from 'src/common/dto/list-query.dto';

export class DeviceQueryDto extends ListQueryDto {
  @IsOptional()
  @IsString()
  deviceTypeId?: string;
}
