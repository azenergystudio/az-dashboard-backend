import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength, Matches, MaxLength } from 'class-validator';

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(10, { message: 'The password must have at least 10 characters.' })
  @MaxLength(128)
  @Matches(/[A-Za-z]/, { message: 'The password must contain a letter.' })
  @Matches(/\d/, { message: 'The password must contain a number.' })
  password!: string;

  /**
   * Required for super admins. Organization admins may omit it: the role is
   * forced to USER for them.
   */
  @IsOptional()
  @IsString()
  roleId?: string;

  /**
   * Super admin only, and required unless the new user is a SUPER_ADMIN.
   * Ignored for organization admins (their own organization is used).
   */
  @IsOptional()
  @IsString()
  organizationId?: string | null;

  /**
   * Super admin only, organization admins only: this admin decides when the
   * platform team (super admins) may access the organization.
   */
  @IsOptional()
  @IsBoolean()
  supportControl?: boolean;

  /** USER role: the buildings this person may see (ids of buildings in their organization). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  buildingIds?: string[];
}
