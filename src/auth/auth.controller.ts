import { Controller, Get, UseGuards, Req, Body, Post, HttpException, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { clearLoginFailures, loginBlocked, recordLoginFailure } from '../support/security.middleware';

import { AuthService } from './services/auth.service';
import { LoginDto } from './dto/login.dto';
import { LoginResponse } from './interfaces/login-response.interface';

import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { AuthRequest } from './types/auth-request-type';
import { Public } from './decorators/public.decorator';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @Public()
  async login(@Body() loginDto: LoginDto, @Req() req: Request): Promise<LoginResponse> {
    const ip = String((req.headers['x-forwarded-for'] as string) ?? req.ip ?? '').split(',')[0].trim();
    const email = String(loginDto.email ?? '');
    if (loginBlocked(ip, email))
      throw new HttpException('Too many failed sign-in attempts. Please wait 15 minutes and try again.', HttpStatus.TOO_MANY_REQUESTS);
    try {
      const result = await this.authService.login(loginDto);
      clearLoginFailures(ip, email);
      return result;
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === HttpStatus.UNAUTHORIZED) recordLoginFailure(ip, email);
      throw error;
    }
  }

  @Post('refresh')
  @Public()
  async refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto.refreshToken);
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  logout(@Req() req: AuthRequest) {
    return this.authService.logout(req.user.sessionId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@Req() req: AuthRequest) {
    return this.authService.me(req.user.id);
  }
}
