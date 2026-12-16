import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

class SeriesRefDto {
  @IsString() buildingId!: string;
  @IsString() entityId!: string;
  @IsString() parameterId!: string;
  /** Optional period (from inclusive, to exclusive). */
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}

export class MoveSeriesDto extends SeriesRefDto {
  /** Other device / equipment of the building (default: the same item). */
  @IsOptional() @IsString() targetEntityId?: string;
  /** Existing parameter … */
  @IsOptional() @IsString() targetParameterId?: string;
  /** … or a parameter name (created when it does not exist). */
  @IsOptional() @IsString() @MaxLength(200) targetParameterName?: string;
  @IsOptional() @IsString() @MaxLength(40) targetUnit?: string;
  /** Replace values the target already has at the same times. */
  @IsOptional() @IsBoolean() overwrite?: boolean;
}

export class AdjustSeriesDto extends SeriesRefDto {
  @IsIn(['SCALE', 'OFFSET', 'SET']) operation!: 'SCALE' | 'OFFSET' | 'SET';
  @IsNumber({ allowNaN: false, allowInfinity: false }) value!: number;
}

export class DeleteSeriesDto extends SeriesRefDto {}

export class SeriesValuesQueryDto {
  @IsString() buildingId!: string;
  @IsString() entityId!: string;
  @IsString() parameterId!: string;
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

class ValueEditDto {
  @IsString() id!: string;
  /** null deletes the value. */
  @IsOptional() @IsNumber({ allowNaN: false, allowInfinity: false }) value?:
    number | null;
}

export class UpdateValuesDto {
  @IsString() buildingId!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ValueEditDto)
  items!: ValueEditDto[];
}

export class RenameEndUseDto {
  @IsString() buildingId!: string;
  @IsString() endUseId!: string;
  @IsString() @MaxLength(120) name!: string;
}
