import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  MinLength, Matches, MaxLength } from 'class-validator';

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  /** Optional password reset by an administrator. */
  @IsOptional()
  @IsString()
  @MinLength(10, { message: 'The password must have at least 10 characters.' })
  @MaxLength(128)
  @Matches(/[A-Za-z]/, { message: 'The password must contain a letter.' })
  @Matches(/\d/, { message: 'The password must contain a number.' })
  password?: string;

  /** Super admin: any role. Organization admin: only promote a User to Organization admin. */
  @IsOptional()
  @IsString()
  roleId?: string;

  /** Super admin only. */
  @IsOptional()
  @IsString()
  organizationId?: string | null;

  /**
   * Super admin only. Give an organization admin control over support access.
   * Once given it can only be taken back while the organization's support access
   * is switched on (so the client stays in charge).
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
