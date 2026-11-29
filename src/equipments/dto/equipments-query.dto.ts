import { IsOptional, IsString } from 'class-validator';
import { ListQueryDto } from 'src/common/dto/list-query.dto';

export class EquipmentQueryDto extends ListQueryDto {
  @IsOptional()
  @IsString()
  equipmentTypeId?: string;
}
