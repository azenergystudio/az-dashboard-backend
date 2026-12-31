import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { DatabaseMode } from '../../generated/prisma/client';

export class CreateOrganizationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  address?: string;

  /** Logo as a data URL (PNG / JPEG / WebP / SVG, at most ~400 kB). Send null to remove. */
  @IsOptional()
  @IsString()
  @Matches(/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/, {
    message: 'logo must be a PNG, JPEG, WebP or SVG image.',
  })
  @MaxLength(560_000, { message: 'The logo is too large (max about 400 kB).' })
  logo?: string | null;

  /** Show this organization's logo and name in the sidebar instead of AZ Energy Studio. */
  @IsOptional()
  @IsBoolean()
  useOwnBranding?: boolean;

  /** Super admin: AZ Energy Studio watermark + rights line on PDF reports. */
  @IsOptional()
  @IsBoolean()
  reportBranding?: boolean;

  /** Super admin: users of this organization may switch the interface to Arabic. */
  @IsOptional()
  @IsBoolean()
  arabicEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  brandName?: string | null;

  /** Browser-tab icon (favicon) as a data URL: PNG, SVG or ICO, at most ~400 kB. Send null to remove. */
  @IsOptional()
  @IsString()
  @Matches(/^data:image\/(png|svg\+xml|x-icon|vnd\.microsoft\.icon|webp|jpeg);base64,[A-Za-z0-9+/=]+$/, {
    message: 'The web icon must be a PNG, SVG, ICO, WebP or JPEG image.',
  })
  @MaxLength(560_000, { message: 'The web icon is too large (max about 400 kB).' })
  webIcon?: string | null;

  /** Browser-tab title. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  webTitle?: string | null;

  /**
   * Colour theme: "#primary,#accent" (two hex colours, optionally ",dark" for a dark sidebar),
   * or "custom:<id>" for a theme made on the Custom theme page. Send null for the AZ Energy theme.
   */
  @IsOptional()
  @IsString()
  // Optionally followed by a chart palette that recolours only the charts: ";charts=trivandi".
  @Matches(/^((#[0-9a-fA-F]{6},#[0-9a-fA-F]{6}(,dark)?|custom:[a-z0-9]{8,40})(;charts=[a-z0-9-]{2,30})?|charts=[a-z0-9-]{2,30})$/, {
    message: 'theme must be two colours like "#123d32,#20bfa7" (optionally followed by ",dark"), or a saved custom theme, optionally followed by ";charts=<palette>".',
  })
  theme?: string | null;

  /**
   * SHARED: data stays in the platform database (isolated by organization).
   * DEDICATED: a separate PostgreSQL database is provisioned for this client so
   * the dashboard can be deployed on the client's own server/domain.
   */
  @IsOptional()
  @IsEnum(DatabaseMode)
  databaseMode?: DatabaseMode;

  /** DEDICATED only. Defaults to "az_org_<slug>". Lowercase letters, digits, underscores. */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{2,62}$/, {
    message:
      'databaseName must start with a letter and contain only lowercase letters, digits and underscores (3-63 chars).',
  })
  databaseName?: string;

  /**
   * DEDICATED only. Copy platform super-admin accounts (with their hashed
   * passwords) into the client database so AZ Energy can still sign in to
   * manage the client's deployment. Defaults to true.
   */
  @IsOptional()
  @IsBoolean()
  copySuperAdmins?: boolean;
}
