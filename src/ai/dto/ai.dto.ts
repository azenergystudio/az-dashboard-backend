import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class DiagnoseDto {
  @IsIn(['building', 'device', 'equipment'])
  scope!: 'building' | 'device' | 'equipment';

  @IsOptional()
  @IsString()
  buildingId?: string;

  @IsOptional()
  @IsString()
  entityId?: string;

  /** Ask the local model to explain the findings (default true when a model is configured). */
  @IsOptional()
  @IsBoolean()
  explain?: boolean;
}

export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MaxLength(4000)
  content!: string;
}

export class ChatDto {
  @IsString()
  buildingId!: string;

  /** Device / equipment the user is looking at (optional context). */
  @IsOptional()
  @IsString()
  entityId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages!: ChatMessageDto[];
}
