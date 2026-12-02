import {
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class UploadFloorPlanDto {
  /** data:image/png;base64,.... (PNG, JPEG, WEBP or SVG, up to ~10 MB). */
  @IsString()
  @Matches(/^data:image\/(png|jpe?g|webp|svg\+xml);base64,/, {
    message: 'dataUrl must be a base64 PNG, JPEG, WEBP or SVG data URL.',
  })
  dataUrl!: string;

  /** Natural pixel size of the image, measured by the browser. */
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(20000)
  width?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(20000)
  height?: number;
}
