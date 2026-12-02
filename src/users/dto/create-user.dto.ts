import {
  IsBoolean,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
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
}
