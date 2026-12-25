import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { Request } from 'express';

import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import { SessionsService } from 'src/sessions/sessions.service';
import { UsersService } from 'src/users/users.service';
import { ORGANIZATION_HEADER, ROLE_NAMES } from 'src/tenancy/tenancy.service';
import { SupportAccessService } from 'src/support/support-access.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly usersService: UsersService,
    private readonly sessionsService: SessionsService,
    private readonly supportAccess: SupportAccessService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      algorithms: ['HS256'],
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
      passReqToCallback: true,
    });
  }

  async validate(
    request: Request,
    payload: JwtPayload,
  ): Promise<AuthenticatedUser> {
    // Only access tokens are accepted here (a refresh token must never work as an access token).
    if ((payload as { typ?: string }).typ !== 'access') throw new UnauthorizedException();
    const session = await this.sessionsService.findSession(payload.sessionId);
    if (!session || session.isRevoked || session.expiresAt < new Date()) {
      throw new UnauthorizedException();
    }

    const user = await this.usersService.findById(payload.sub);
    if (!user || !user.isActive || !user.role.isActive) {
      throw new UnauthorizedException();
    }

    if (user.organization && !user.organization.isActive) {
      throw new UnauthorizedException('Organization is inactive.');
    }

    // Role and organization come from the database, not the token, so changes
    // made by a super admin apply to the next request.
    const roleName = user.role.name;
    const headerValue = request.headers[ORGANIZATION_HEADER];
    const selectedOrganizationId =
      roleName === ROLE_NAMES.SUPER_ADMIN &&
      typeof headerValue === 'string' &&
      headerValue.trim()
        ? headerValue.trim()
        : null;

    return {
      id: user.id,
      sub: user.id,
      email: user.email,
      name: user.name,
      roleId: user.roleId,
      roleName,
      organizationId: user.organizationId,
      sessionId: payload.sessionId,
      selectedOrganizationId,
      lockedOrganizationIds:
        roleName === ROLE_NAMES.SUPER_ADMIN
          ? await this.supportAccess.lockedOrganizationIds()
          : undefined,
      // Users see only the buildings they are given; admins see their whole organization.
      buildingIds:
        roleName === ROLE_NAMES.USER
          ? ((user as { buildings?: { buildingId: string }[] }).buildings ?? []).map((b) => b.buildingId)
          : undefined,
    };
  }
}
