import { IsObject, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SaveCustomThemeDto {
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string | null;

  /** { tokenName: "#rrggbb" } for light mode. */
  @IsObject()
  light!: Record<string, string>;

  /** { tokenName: "#rrggbb" } for dark mode. */
  @IsObject()
  dark!: Record<string, string>;
}
