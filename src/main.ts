import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter';
import { PrismaService } from './prisma/prisma.service';
import { securityHeaders } from './support/security.middleware';
import { activityLogMiddleware } from './support/activity-log.middleware';

// PredictedData.id / LiveData.id / IngestionKey.totalReadings are BIGINT: serialize them as strings in JSON.
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function (
  this: bigint,
) {
  return this.toString();
};

/**
 * Refuses to start in production with weak or shared JWT secrets: with the same
 * secret for access and refresh tokens, or a short guessable one, tokens could
 * be forged or swapped. In development it only warns.
 */
function checkSecrets() {
  const access = process.env.JWT_SECRET ?? '';
  const refresh = process.env.JWT_REFRESH_SECRET ?? '';
  const problems: string[] = [];
  if (access.length < 32) problems.push('JWT_SECRET is shorter than 32 characters');
  if (refresh.length < 32) problems.push('JWT_REFRESH_SECRET is shorter than 32 characters');
  if (access && access === refresh) problems.push('JWT_SECRET and JWT_REFRESH_SECRET are the same');
  if (/change-me/i.test(access + refresh)) problems.push('a JWT secret still has its example value');
  if (!problems.length) return;
  const message = `Insecure configuration: ${problems.join('; ')}. Generate new values with: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`;
  if (process.env.NODE_ENV === 'production') throw new Error(message);
  console.warn(`WARNING – ${message}`);
}

async function bootstrap() {
  checkSecrets();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Security headers on every response; do not advertise the framework.
  app.disable('x-powered-by');
  app.use(securityHeaders);

  // CSV imports and floor-plan images are sent as JSON.
  app.useBodyParser('json', { limit: process.env.BODY_LIMIT ?? '25mb' });
  app.useBodyParser('urlencoded', {
    limit: process.env.BODY_LIMIT ?? '25mb',
    extended: true,
  });

  // Accept both spellings; the shipped .env used CORS_ORIGIN while the code read
  // CORS_ORIGINS, so CORS silently fell back to localhost only.
  const allowedOrigins = (
    process.env.CORS_ORIGINS ??
    process.env.CORS_ORIGIN ??
    ''
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.enableCors({
    origin:
      allowedOrigins.length > 0 ? allowedOrigins : 'http://localhost:5173',
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // X-Organization-Id: organization selected by a super admin in the sidebar.
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Organization-Id',
      'X-Api-Key',
    ],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  app.useGlobalFilters(new PrismaExceptionFilter());
  // Activity log (Support → Activity log): every change and every failed request.
  app.use(activityLogMiddleware(app.get(PrismaService)));

  await app.listen(process.env.PORT ?? 3001);
}

bootstrap();
