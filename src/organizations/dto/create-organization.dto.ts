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

  @IsOptional()
  @IsString()
  logo?: string;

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
