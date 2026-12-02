import { Injectable, NotFoundException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SupportAccessService } from './support-access.service';
import { ActivityQueryDto } from './support.dto';

const STARTED = new Date();
let version = 'unknown';
try {
  version =
    JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
      .version ?? 'unknown';
} catch {
  /* not critical */
}

/** Super-admin support tools: activity log and system health. */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supportAccess: SupportAccessService,
  ) {}

  /** Activity log with filters. Organizations with support access off are left out. */
  async activity(query: ActivityQueryDto) {
    const locked = await this.supportAccess.lockedOrganizationIds();
    const where: Prisma.AuditLogWhereInput = {};
    const and: Prisma.AuditLogWhereInput[] = [];
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }
    if (query.organizationId) where.organizationId = query.organizationId;
    if (locked.length)
      and.push({
        OR: [{ organizationId: null }, { organizationId: { notIn: locked } }],
      });
    if (query.userId) where.userId = query.userId;
    if (query.success) where.success = query.success === 'true';
    if (query.method) where.method = query.method;
    if (query.resource) where.resource = query.resource;
    if (query.search?.trim()) {
      const text = query.search.trim();
      and.push({
        OR: [
          { actorEmail: { contains: text, mode: 'insensitive' } },
          { actorName: { contains: text, mode: 'insensitive' } },
          { endpoint: { contains: text, mode: 'insensitive' } },
          { targetId: text },
        ],
      });
    }
    if (and.length) where.AND = and;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [
          { createdAt: query.order === 'asc' ? 'asc' : 'desc' },
          { seqNo: query.order === 'asc' ? 'asc' : 'desc' },
        ],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: {
          id: true,
          seqNo: true,
          createdAt: true,
          method: true,
          endpoint: true,
          action: true,
          resource: true,
          targetId: true,
          statusCode: true,
          success: true,
          executionTime: true,
          actorEmail: true,
          actorName: true,
          actorRole: true,
          ipAddress: true,
          organization: { select: { id: true, name: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return {
      data: rows,
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  async activityItem(id: string) {
    const row = await this.prisma.auditLog.findUnique({
      where: { id },
      include: { organization: { select: { id: true, name: true } } },
    });
    if (!row) throw new NotFoundException('Entry not found.');
    const locked = await this.supportAccess.lockedOrganizationIds();
    if (row.organizationId && locked.includes(row.organizationId))
      throw new NotFoundException('Entry not found.');
    return row;
  }

  /** One page with what a support engineer checks first. */
  async health() {
    const started = Date.now();
    await this.prisma.$queryRaw`SELECT 1`;
    const dbLatencyMs = Date.now() - started;

    const [size] = await this.prisma.$queryRaw<
      { bytes: bigint }[]
    >`SELECT pg_database_size(current_database()) AS bytes`;
    const tables = await this.prisma.$queryRaw<
      { table: string; rows: number }[]
    >`
      SELECT c.relname AS table, GREATEST(c.reltuples, 0)::bigint::int AS rows
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind = 'r'
        AND c.relname IN ('LiveData', 'PredictedData', 'LatestValue', 'AuditLog', 'WeatherReading', 'EnergyScenarioResult', 'User', 'Device', 'Equipment')
      ORDER BY rows DESC`;

    const locked = await this.supportAccess.lockedOrganizationIds();
    const lockedFilter = locked.length
      ? Prisma.sql`AND b."organizationId" NOT IN (${Prisma.join(locked)})`
      : Prisma.empty;
    const liveFeeds = await this.prisma.$queryRaw<
      {
        buildingId: string;
        building: string;
        organization: string;
        lastLive: Date | null;
        liveParameters: number;
        lastPredicted: Date | null;
      }[]
    >`
      SELECT b."id" AS "buildingId", b."name" AS building, o."name" AS organization,
             MAX(l."recordedAt") FILTER (WHERE l."kind" = 'LIVE') AS "lastLive",
             COUNT(*) FILTER (WHERE l."kind" = 'LIVE')::int AS "liveParameters",
             MAX(l."recordedAt") FILTER (WHERE l."kind" = 'PREDICTED') AS "lastPredicted"
      FROM "Building" b JOIN "Organization" o ON o."id" = b."organizationId"
      LEFT JOIN "LatestValue" l ON l."buildingId" = b."id"
      WHERE b."isActive" = true ${lockedFilter}
      GROUP BY 1, 2, 3 ORDER BY 3, 2`;

    const keys = await this.prisma.ingestionKey.findMany({
      where: {
        revokedAt: null,
        ...(locked.length ? { organizationId: { notIn: locked } } : {}),
      },
      select: {
        id: true,
        name: true,
        prefix: true,
        isActive: true,
        lastUsedAt: true,
        lastIp: true,
        totalReadings: true,
        organization: { select: { name: true } },
        building: { select: { name: true } },
      },
      orderBy: { lastUsedAt: { sort: 'desc', nulls: 'last' } },
    });

    const since = new Date(Date.now() - 24 * 3_600_000);
    const [changes, failures, failedLogins] = await Promise.all([
      this.prisma.auditLog.count({
        where: { createdAt: { gte: since }, success: true },
      }),
      this.prisma.auditLog.count({
        where: { createdAt: { gte: since }, success: false },
      }),
      this.prisma.auditLog.count({
        where: {
          createdAt: { gte: since },
          success: false,
          endpoint: '/auth/login',
        },
      }),
    ]);
    const topErrors = await this.prisma.$queryRaw<
      { endpoint: string; statusCode: number; count: number; last: Date }[]
    >`
      SELECT "action" AS endpoint, "statusCode", COUNT(*)::int AS count, MAX("createdAt") AS last
      FROM "AuditLog" WHERE "createdAt" >= ${since} AND "success" = false
      GROUP BY 1, 2 ORDER BY count DESC LIMIT 10`;

    const memory = process.memoryUsage();
    return {
      server: {
        version,
        node: process.version,
        environment: process.env.NODE_ENV ?? 'development',
        startedAt: STARTED,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: Math.round(memory.rss / 1_048_576),
        time: new Date(),
      },
      database: {
        latencyMs: dbLatencyMs,
        sizeMb: Math.round(Number(size?.bytes ?? 0) / 1_048_576),
        tables,
      },
      liveFeeds: liveFeeds.map((feed) => {
        const ageMinutes = feed.lastLive
          ? Math.round(
              (Date.now() - new Date(feed.lastLive).getTime()) / 60_000,
            )
          : null;
        return {
          ...feed,
          ageMinutes,
          status:
            ageMinutes === null
              ? 'none'
              : ageMinutes <= 15
                ? 'ok'
                : ageMinutes <= 24 * 60
                  ? 'late'
                  : 'stopped',
        };
      }),
      ingestionKeys: keys.map((key) => ({
        ...key,
        totalReadings: Number(key.totalReadings),
      })),
      activity: { since, changes, failures, failedLogins, topErrors },
      hiddenOrganizations: locked.length,
    };
  }
}
