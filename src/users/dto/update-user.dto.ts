import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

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
  @MinLength(8)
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
}
