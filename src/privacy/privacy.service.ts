import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomBytes } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { isSuperAdmin, ROLE_NAMES } from '../tenancy/tenancy.service';
import { PasswordService } from '../auth/services/password.service';

/** Bump when the Terms of Service or Privacy Policy change materially: everyone is asked to accept again. */
export const CURRENT_TERMS_VERSION = '2026-12-16';

const REQUEST_TYPES = ['EXPORT', 'CORRECTION', 'DELETION', 'OTHER'] as const;
type RequestType = (typeof REQUEST_TYPES)[number];

const DAY = 86_400_000;

/**
 * Personal-data rights (UAE PDPL / GDPR style):
 *  - consent record: which Terms / Privacy version a user accepted and when;
 *  - "download my data" (access / portability);
 *  - requests for correction or deletion, handled by an administrator, who can
 *    erase (anonymise) the account in one step;
 *  - retention: activity-log entries and old sessions are deleted automatically.
 */
@Injectable()
export class PrivacyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Privacy');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
  ) {}

  // ------------------------------------------------------------ retention

  onModuleInit() {
    // First run shortly after start-up, then once a day.
    this.timer = setTimeout(() => {
      void this.applyRetention();
      this.timer = setInterval(() => void this.applyRetention(), DAY);
    }, 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }

  /** Days to keep the activity log (IP addresses, browsers, request bodies). Default 365. */
  private retentionDays() {
    const days = Number(process.env.AUDIT_LOG_RETENTION_DAYS ?? 365);
    return Number.isFinite(days) && days >= 30 ? days : 365;
  }

  async applyRetention() {
    try {
      const logBefore = new Date(Date.now() - this.retentionDays() * DAY);
      const logs = await this.prisma.auditLog.deleteMany({ where: { createdAt: { lt: logBefore } } });
      // Sessions: expired or revoked ones are useless after 30 days.
      const sessionBefore = new Date(Date.now() - 30 * DAY);
      const sessions = await this.prisma.userSession.deleteMany({
        where: { OR: [{ expiresAt: { lt: sessionBefore } }, { isRevoked: true, updatedAt: { lt: sessionBefore } }] },
      });
      if (logs.count || sessions.count)
        this.logger.log(`Retention: removed ${logs.count} activity-log entries and ${sessions.count} old sessions.`);
    } catch (error) {
      this.logger.warn(`Retention run failed: ${(error as Error).message}`);
    }
  }

  // ------------------------------------------------------------ consent

  async acceptTerms(user: AuthenticatedUser, version: string) {
    if (version !== CURRENT_TERMS_VERSION)
      throw new BadRequestException('Please reload the page: the terms have changed.');
    await this.prisma.user.update({
      where: { id: user.id },
      data: { termsVersion: version, termsAcceptedAt: new Date() },
    });
    return { termsVersion: version, termsAcceptedAt: new Date().toISOString() };
  }

  // ------------------------------------------------------------ access / export

  /** Everything stored about the signed-in person (not their organization's building data). */
  async exportMine(user: AuthenticatedUser) {
    const account = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: {
        id: true,
        name: true,
        email: true,
        isActive: true,
        termsVersion: true,
        termsAcceptedAt: true,
        createdAt: true,
        updatedAt: true,
        role: { select: { name: true } },
        organization: { select: { name: true } },
        permissions: { select: { permission: { select: { name: true } } } },
      },
    });
    if (!account) throw new NotFoundException('Account not found.');
    const [sessions, activity, requests] = await Promise.all([
      this.prisma.userSession.findMany({
        where: { userId: user.id },
        select: { deviceName: true, deviceType: true, browser: true, operatingSystem: true, ipAddress: true, loginAt: true, lastActivityAt: true, expiresAt: true, isRevoked: true },
        orderBy: { loginAt: 'desc' },
        take: 500,
      }),
      this.prisma.auditLog.findMany({
        where: { userId: user.id },
        select: { createdAt: true, method: true, endpoint: true, statusCode: true, success: true, ipAddress: true, userAgent: true },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      }),
      this.prisma.privacyRequest.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } }),
    ]);
    return {
      exportedAt: new Date().toISOString(),
      note: 'Personal data held about you in the AZ Energy dashboard. Building and energy data belong to your organization and are not personal data about you.',
      account: {
        ...account,
        role: account.role?.name ?? null,
        organization: account.organization?.name ?? null,
        permissions: account.permissions.map((p) => p.permission.name),
      },
      sessions,
      activityLog: activity,
      privacyRequests: requests,
    };
  }

  // ------------------------------------------------------------ requests

  async createRequest(user: AuthenticatedUser, body: { type?: string; message?: string }) {
    const type = String(body.type ?? '').toUpperCase() as RequestType;
    if (!REQUEST_TYPES.includes(type)) throw new BadRequestException('Choose what you would like us to do.');
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
    const account = await this.prisma.user.findUnique({ where: { id: user.id }, select: { email: true, name: true, organizationId: true } });
    if (!account) throw new NotFoundException('Account not found.');
    const open = await this.prisma.privacyRequest.findFirst({ where: { userId: user.id, type, status: 'OPEN' } });
    if (open) return open;
    return this.prisma.privacyRequest.create({
      data: { userId: user.id, userEmail: account.email, userName: account.name, organizationId: account.organizationId, type, message: message || null },
    });
  }

  listMine(user: AuthenticatedUser) {
    return this.prisma.privacyRequest.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
  }

  private canHandle(user: AuthenticatedUser) {
    return isSuperAdmin(user) || user.roleName === ROLE_NAMES.ORGANIZATION_ADMIN;
  }

  /** Super admin: all requests. Organization admin: their organization's. */
  listToHandle(user: AuthenticatedUser) {
    if (!this.canHandle(user)) throw new ForbiddenException('Only administrators handle privacy requests.');
    return this.prisma.privacyRequest.findMany({
      where: isSuperAdmin(user)
        ? user.lockedOrganizationIds?.length
          ? { OR: [{ organizationId: null }, { organizationId: { notIn: user.lockedOrganizationIds } }] }
          : {}
        : { organizationId: user.organizationId ?? '__none__' },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      take: 500,
    });
  }

  async resolve(user: AuthenticatedUser, id: string, body: { status?: string; response?: string; erase?: boolean }) {
    if (!this.canHandle(user)) throw new ForbiddenException('Only administrators handle privacy requests.');
    const request = await this.prisma.privacyRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('Request not found.');
    if (!isSuperAdmin(user) && request.organizationId !== user.organizationId) throw new ForbiddenException();
    const status = String(body.status ?? 'DONE').toUpperCase();
    if (!['OPEN', 'DONE', 'REJECTED'].includes(status)) throw new BadRequestException('Invalid status.');

    if (body.erase) {
      if (request.type !== 'DELETION' || !request.userId) throw new BadRequestException('Only a deletion request can erase an account.');
      if (request.userId === user.id) throw new BadRequestException('You cannot erase your own account here.');
      await this.eraseUser(request.userId);
    }

    return this.prisma.privacyRequest.update({
      where: { id },
      data: {
        status: status as 'OPEN' | 'DONE' | 'REJECTED',
        response: typeof body.response === 'string' ? body.response.trim().slice(0, 2000) || null : request.response,
        resolvedAt: status === 'OPEN' ? null : new Date(),
        resolvedBy: status === 'OPEN' ? null : user.email,
      },
    });
  }

  /**
   * Erases a person: the account is anonymised and deactivated (so records that
   * point to it keep working), sessions are deleted and their identity is
   * removed from the activity log.
   */
  private async eraseUser(userId: string) {
    const tag = randomBytes(6).toString('hex');
    await this.prisma.$transaction([
      this.prisma.userSession.deleteMany({ where: { userId } }),
      this.prisma.userPermission.deleteMany({ where: { userId } }),
      this.prisma.auditLog.updateMany({
        where: { userId },
        data: { actorEmail: null, actorName: 'Erased user', ipAddress: null, userAgent: null },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: {
          name: 'Erased user',
          email: `erased-${tag}@invalid.local`,
          password: await this.passwords.hash(randomBytes(32).toString('hex')),
          isActive: false,
          supportControl: false,
        },
      }),
    ]);
  }
}
