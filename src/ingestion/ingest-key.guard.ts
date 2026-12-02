import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';

export const hashKey = (key: string) =>
  createHash('sha256').update(key).digest('hex');

/**
 * Authenticates live-data gateways with an ingestion key sent as
 * `X-Api-Key: azk_…` or `Authorization: Bearer azk_…`. No user session is
 * involved; the key decides the organization (and optionally the building).
 */
@Injectable()
export class IngestKeyGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const header = (request.headers['x-api-key'] as string) || '';
    const bearer = ((request.headers['authorization'] as string) || '').replace(
      /^Bearer\s+/i,
      '',
    );
    const key = (header || bearer).trim();
    if (!key.startsWith('azk_'))
      throw new UnauthorizedException(
        'Send an ingestion key in the X-Api-Key header.',
      );
    const record = await (this.prisma as any).ingestionKey.findUnique({
      where: { keyHash: hashKey(key) },
    });
    if (!record || !record.isActive || record.revokedAt)
      throw new UnauthorizedException('Invalid or revoked ingestion key.');
    const organization = await this.prisma.organization.findUnique({
      where: { id: record.organizationId },
      select: { isActive: true },
    });
    if (!organization?.isActive)
      throw new UnauthorizedException('Organization is inactive.');
    request.ingestionKey = record;
    return true;
  }
}
