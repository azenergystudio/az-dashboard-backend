import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

import { JwtPayload } from '../interfaces/jwt-payload.interface';

@Injectable()
export class TokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async generateAccessToken(payload: JwtPayload) {
    return this.jwtService.signAsync({ ...payload, typ: 'access' }, { algorithm: 'HS256' });
  }

  async generateRefreshToken(payload: JwtPayload) {
    return this.jwtService.signAsync({ ...payload, typ: 'refresh' }, {
      algorithm: 'HS256',
      secret: this.configService.getOrThrow('JWT_REFRESH_SECRET'),
      expiresIn: this.configService.getOrThrow('JWT_REFRESH_EXPIRES_IN'),
    });
  }

  async generateTokens(payload: JwtPayload) {
    const accessToken = await this.generateAccessToken(payload);

    const refreshToken = await this.generateRefreshToken(payload);

    return {
      accessToken,
      refreshToken,
    };
  }

  async verifyAccessToken(token: string) {
    const payload = await this.jwtService.verifyAsync<JwtPayload & { typ?: string }>(token, { algorithms: ['HS256'] });
    if (payload.typ !== 'access') throw new UnauthorizedException();
    return payload;
  }

  async verifyRefreshToken(token: string) {
    let payload: JwtPayload & { typ?: string };
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload & { typ?: string }>(token, {
        secret: this.configService.getOrThrow('JWT_REFRESH_SECRET'),
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException();
    }
    // An access token must never be usable as a refresh token.
    if (payload.typ !== 'refresh') throw new UnauthorizedException();
    return payload;
  }

  decode(token: string) {
    return this.jwtService.decode(token) as JwtPayload;
  }
}
