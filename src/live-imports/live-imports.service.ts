import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService, isSuperAdmin } from '../tenancy/tenancy.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { LatestValuesService } from '../readings/latest-values.service';
import { LiveImportDto, LiveResolveDto } from './dto/live-import.dto';
import { canonicalParameterName } from '../common/utils/parameter-name.util';
import { canImport, PermissionsList as PL } from '../auth/constants/permissions';

type Kind = 'DEVICE' | 'EQUIPMENT';
type Target = {
  kind: Kind;
  id: string;
  tag: string;
  parameterId: string;
  parameter: string;
};
type SeriesSummary = {
  key: string;
  entityType: Kind;
  entityId: string;
  tag: string;
  parameterId: string;
  parameter: string;
  inserted: number;
  duplicates: number;
  conflicts: number;
  /** Merged [from, to] ISO ranges of inserted rows. */
  ranges: [string, string][];
};
type Summary = {
  series: SeriesSummary[];
  rejected: { column: string; reason: string }[];
};

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** "Supply Fan Power (kW)" → { name: "Supply Fan Power", unit: "kW" } */
function splitNameAndUnit(text: string) {
  const match = text.trim().match(/^(.*?)\s*[([]\s*([^()[\]]+?)\s*[)\]]\s*$/);
  return match
    ? { name: match[1].trim(), unit: match[2] }
    : { name: text.trim(), unit: null };
}

function mergeRanges(ranges: [number, number][], gapMs: number) {
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from - last[1] <= gapMs) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/**
 * Live data from a CSV file, to fill gaps in the live feed.
 *
 * For every value in the file the live table is checked around its time
 * (± half the file's interval):
 *   - nothing stored     → the value is inserted at once (marked with the batch id);
 *   - the same value     → skipped as a duplicate;
 *   - a different value  → kept aside as a conflict. A super admin then chooses,
 *                          per value, per day or for all: keep the live value or
 *                          use the CSV value.
 * A batch can be undone: inserted rows are deleted and replaced live rows restored.
 */
@Injectable()
export class LiveImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly authorization: AuthorizationService,
    private readonly latestValues: LatestValuesService,
  ) {}

  private async assertCanImport(user: AuthenticatedUser) {
    if (isSuperAdmin(user)) return;
    const permissions = await this.authorization.getPermissions(
      user.id,
      user.roleId,
    );
    if (!canImport(permissions, PL.LIVE_DATA_CREATE, PL.SMART_IMPORT_EXECUTE))
      throw new ForbiddenException(
        'You do not have permission to import data.',
      );
  }

  private assertSuperAdmin(user: AuthenticatedUser) {
    if (!isSuperAdmin(user))
      throw new ForbiddenException(
        'Only a super admin can review live data imports.',
      );
  }

  // ------------------------------------------------------------------ upload

  private async resolveColumns(buildingId: string, dto: LiveImportDto) {
    const inBuilding = { room: { floor: { buildingId } } };
    const [devices, equipment, parameters] = await Promise.all([
      this.prisma.device.findMany({
        where: inBuilding,
        select: { id: true, tag: true },
      }),
      this.prisma.equipment.findMany({
        where: inBuilding,
        select: { id: true, tag: true },
      }),
      this.prisma.parameter.findMany({ select: { id: true, name: true } }),
    ]);
    const ids = [...devices.map((d) => d.id), ...equipment.map((e) => e.id)];
    const points = ids.length
      ? await (this.prisma as any).assetParameter.findMany({
          where: {
            pointName: { not: null },
            OR: [{ deviceId: { in: ids } }, { equipmentId: { in: ids } }],
          },
          select: {
            deviceId: true,
            equipmentId: true,
            parameterId: true,
            pointName: true,
          },
        })
      : [];
    const deviceByTag = new Map(devices.map((d) => [squash(d.tag), d]));
    const equipmentByTag = new Map(equipment.map((e) => [squash(e.tag), e]));
    const tagOf = new Map<string, string>([
      ...devices.map((d) => [d.id, d.tag] as [string, string]),
      ...equipment.map((e) => [e.id, e.tag] as [string, string]),
    ]);
    const parameterByName = new Map(parameters.map((p) => [squash(p.name), p]));
    const parameterName = new Map(parameters.map((p) => [p.id, p.name]));
    const pointByName = new Map<string, any>(
      points.map((p: any) => [squash(p.pointName), p]),
    );

    const rejected: { column: string; reason: string }[] = [];
    const targets: (Target | null)[] = dto.columns.map((column) => {
      const label = `${column.entity ? `${column.entity} · ` : ''}${column.parameter}`;
      // A BMS point name as the header (no tag row).
      const point =
        pointByName.get(squash(column.parameter)) ??
        (column.entity
          ? pointByName.get(squash(`${column.entity}.${column.parameter}`))
          : undefined);
      if (point && !column.entity) {
        const id = point.deviceId ?? point.equipmentId;
        return {
          kind: point.deviceId ? 'DEVICE' : 'EQUIPMENT',
          id,
          tag: tagOf.get(id) ?? id,
          parameterId: point.parameterId,
          parameter: parameterName.get(point.parameterId) ?? '',
        };
      }
      if (!column.entity) {
        rejected.push({
          column: label,
          reason:
            'No device / equipment tag above this column, and the header is not a known point name.',
        });
        return null;
      }
      const key = squash(column.entity);
      const device = deviceByTag.get(key);
      const item = device ?? equipmentByTag.get(key);
      if (!item) {
        rejected.push({
          column: label,
          reason: `"${column.entity}" is not a device or equipment tag in this building.`,
        });
        return null;
      }
      const { name } = splitNameAndUnit(column.parameter);
      const parameter = parameterByName.get(squash(name)) ?? parameterByName.get(squash(canonicalParameterName(name)));
      if (!parameter) {
        rejected.push({
          column: label,
          reason: `Parameter "${name}" is not in the parameter catalog.`,
        });
        return null;
      }
      return {
        kind: device ? 'DEVICE' : 'EQUIPMENT',
        id: item.id,
        tag: item.tag,
        parameterId: parameter.id,
        parameter: parameter.name,
      };
    });
    return { targets, rejected };
  }

  async upload(user: AuthenticatedUser, dto: LiveImportDto) {
    await this.assertCanImport(user);
    const building = await this.tenancy.assertBuilding(user, dto.buildingId);
    const times = dto.timestamps.map((t) => new Date(t).getTime());
    const bad = times.findIndex((t) => Number.isNaN(t));
    if (bad >= 0)
      throw new BadRequestException(`Row ${bad + 1} has an invalid time.`);
    for (const [i, column] of dto.columns.entries())
      if (column.values.length !== times.length)
        throw new BadRequestException(
          `Column ${i + 1} has ${column.values.length} values for ${times.length} times.`,
        );
    const minTime = times.reduce((a, b) => Math.min(a, b), Infinity);
    const maxTime = times.reduce((a, b) => Math.max(a, b), -Infinity);
    if (maxTime > Date.now() + 5 * 60_000)
      throw new BadRequestException(
        'The file has times in the future; live data cannot be in the future.',
      );

    let batch = dto.batchId
      ? await (this.prisma as any).liveImportBatch.findUnique({
          where: { id: dto.batchId },
        })
      : null;
    if (dto.batchId && (!batch || batch.buildingId !== dto.buildingId))
      throw new NotFoundException('Import batch not found.');
    if (batch && batch.status === 'REVERTED')
      throw new BadRequestException('This import was undone; start a new one.');

    const interval = Math.max(
      60,
      Math.min(
        86_400,
        Math.round(dto.intervalSeconds ?? batch?.intervalSeconds ?? 3600),
      ),
    );
    const half = (interval * 1000) / 2;
    if (!batch)
      batch = await (this.prisma as any).liveImportBatch.create({
        data: {
          organizationId: building.organizationId,
          buildingId: dto.buildingId,
          fileName: dto.fileName ?? null,
          intervalSeconds: interval,
          createdById: user.id,
          createdByName: user.name ?? user.email,
          summary: { series: [], rejected: [] },
        },
      });

    const { targets, rejected } = await this.resolveColumns(
      dto.buildingId,
      dto,
    );
    const summary: Summary = (batch.summary as Summary) ?? {
      series: [],
      rejected: [],
    };
    for (const r of rejected)
      if (!summary.rejected.some((x) => x.column === r.column))
        summary.rejected.push(r);

    let received = 0;
    let inserted = 0;
    let duplicates = 0;
    let conflicts = 0;
    let rejectedRows = 0;
    const latest: any[] = [];

    for (const [index, column] of dto.columns.entries()) {
      const target = targets[index];
      const points = column.values
        .map((v, i) => ({ t: times[i], v }))
        .filter(
          (p): p is { t: number; v: number } =>
            typeof p.v === 'number' && Number.isFinite(p.v),
        );
      received += points.length;
      if (!target) {
        rejectedRows += points.length;
        continue;
      }
      if (!points.length) continue;
      const from = points.reduce((a, p) => Math.min(a, p.t), Infinity) - half;
      const to = points.reduce((a, p) => Math.max(a, p.t), -Infinity) + half;
      const existing = await this.prisma.$queryRaw<
        { recordedAt: Date; value: number }[]
      >`
        SELECT "recordedAt", "value" FROM "LiveData"
        WHERE "entityId" = ${target.id} AND "parameterId" = ${target.parameterId}
          AND "recordedAt" >= ${new Date(from)} AND "recordedAt" < ${new Date(to)}
        ORDER BY "recordedAt"`;
      const stamps = existing.map((e) => e.recordedAt.getTime());
      const lowerBound = (x: number) => {
        let lo = 0;
        let hi = stamps.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (stamps[mid] < x) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };

      const toInsert: any[] = [];
      const toConflict: any[] = [];
      let seriesDuplicates = 0;
      for (const p of points) {
        const a = lowerBound(p.t - half);
        const b = lowerBound(p.t + half);
        if (a === b) {
          toInsert.push(p);
          continue;
        }
        const window = existing.slice(a, b);
        if (
          window.every(
            (e) =>
              e.recordedAt.getTime() === p.t && Math.abs(e.value - p.v) < 1e-9,
          )
        ) {
          seriesDuplicates++;
          continue;
        }
        toConflict.push({
          batchId: batch.id,
          entityType: target.kind,
          entityId: target.id,
          parameterId: target.parameterId,
          recordedAt: new Date(p.t),
          csvValue: p.v,
          liveValue: window.reduce((s, e) => s + e.value, 0) / window.length,
          liveCount: window.length,
          liveFrom: window[0].recordedAt,
          liveTo: window[window.length - 1].recordedAt,
        });
      }

      const rows = toInsert.map((p) => ({
        buildingId: dto.buildingId,
        entityType: target.kind,
        entityId: target.id,
        deviceId: target.kind === 'DEVICE' ? target.id : null,
        equipmentId: target.kind === 'EQUIPMENT' ? target.id : null,
        parameterId: target.parameterId,
        recordedAt: new Date(p.t),
        value: p.v,
        quality: 'GOOD',
        source: 'API' as const,
        importBatchId: batch.id,
      }));
      let count = 0;
      for (let i = 0; i < rows.length; i += 5000)
        count += (
          await this.prisma.liveData.createMany({
            data: rows.slice(i, i + 5000),
            skipDuplicates: true,
          })
        ).count;
      for (let i = 0; i < toConflict.length; i += 5000)
        await (this.prisma as any).liveImportConflict.createMany({
          data: toConflict.slice(i, i + 5000),
        });
      if (rows.length)
        latest.push(
          rows.reduce((a, b) => (a.recordedAt > b.recordedAt ? a : b)),
        );

      inserted += count;
      duplicates += seriesDuplicates;
      conflicts += toConflict.length;

      const key = `${target.id}|${target.parameterId}`;
      let entry = summary.series.find((s) => s.key === key);
      if (!entry) {
        entry = {
          key,
          entityType: target.kind,
          entityId: target.id,
          tag: target.tag,
          parameterId: target.parameterId,
          parameter: target.parameter,
          inserted: 0,
          duplicates: 0,
          conflicts: 0,
          ranges: [],
        };
        summary.series.push(entry);
      }
      entry.inserted += count;
      entry.duplicates += seriesDuplicates;
      entry.conflicts += toConflict.length;
      const ranges: [number, number][] = [
        ...entry.ranges.map(
          ([a, b]) => [Date.parse(a), Date.parse(b)] as [number, number],
        ),
        ...toInsert.map((p) => [p.t, p.t] as [number, number]),
      ];
      entry.ranges = mergeRanges(ranges, interval * 1000 * 1.5).map(
        ([a, b]) => [new Date(a).toISOString(), new Date(b).toISOString()],
      );
    }

    if (latest.length) await this.latestValues.upsert(latest);

    const fromAt = new Date(minTime);
    const toAt = new Date(maxTime);
    const updated = await (this.prisma as any).liveImportBatch.update({
      where: { id: batch.id },
      data: {
        receivedRows: { increment: received },
        insertedRows: { increment: inserted },
        duplicateRows: { increment: duplicates },
        conflictRows: { increment: conflicts },
        rejectedRows: { increment: rejectedRows },
        fromAt: batch.fromAt && batch.fromAt < fromAt ? batch.fromAt : fromAt,
        toAt: batch.toAt && batch.toAt > toAt ? batch.toAt : toAt,
        summary: summary as unknown as Prisma.InputJsonValue,
      },
    });
    return this.finish(updated.id);
  }

  /** Recomputes the status from the open conflicts. */
  private async finish(batchId: string) {
    const open = await (this.prisma as any).liveImportConflict.count({
      where: { batchId, decision: null },
    });
    const batch = await (this.prisma as any).liveImportBatch.findUnique({
      where: { id: batchId },
    });
    if (batch.status !== 'REVERTED') {
      const status = open > 0 ? 'PENDING_REVIEW' : 'COMPLETED';
      if (status !== batch.status)
        return (this.prisma as any).liveImportBatch
          .update({ where: { id: batchId }, data: { status } })
          .then((b: any) => ({ ...b, openConflicts: open }));
    }
    return { ...batch, openConflicts: open };
  }

  // ------------------------------------------------------------------ read

  async list(user: AuthenticatedUser, buildingId?: string) {
    const where: any = {};
    if (buildingId) {
      await this.tenancy.assertBuilding(user, buildingId);
      where.buildingId = buildingId;
    } else {
      // Organization boundary, support lock and (for users) their buildings only.
      const scope = this.tenancy.buildingWhere(user);
      if (Object.keys(scope).length) where.building = scope;
    }
    const batches = await (this.prisma as any).liveImportBatch.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { building: { select: { id: true, name: true } } },
    });
    const open = batches.length
      ? await this.prisma.$queryRaw<{ batchId: string; open: number }[]>`
          SELECT "batchId", COUNT(*)::int AS open FROM "LiveImportConflict"
          WHERE "batchId" IN (${Prisma.join(batches.map((b: any) => b.id))}) AND "decision" IS NULL
          GROUP BY "batchId"`
      : [];
    const byId = new Map(open.map((o) => [o.batchId, o.open]));
    return batches.map(({ summary: _summary, ...b }: any) => ({
      ...b,
      openConflicts: byId.get(b.id) ?? 0,
    }));
  }

  private async batchFor(user: AuthenticatedUser, id: string) {
    const batch = await (this.prisma as any).liveImportBatch.findUnique({
      where: { id },
      include: {
        building: { select: { id: true, name: true, timezone: true } },
      },
    });
    if (!batch) throw new NotFoundException('Import not found.');
    await this.tenancy.assertBuilding(user, batch.buildingId);
    return batch;
  }

  async detail(user: AuthenticatedUser, id: string) {
    const batch = await this.batchFor(user, id);
    // Conflicts per day, item and parameter, for the review table.
    // Days in the building's time zone; "day" is that local midnight as a UTC instant.
    const tz = batch.building?.timezone || 'UTC';
    const groups = await this.prisma.$queryRaw<any[]>`
      SELECT ((date_trunc('day', (c."recordedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AT TIME ZONE 'UTC') AS day,
             to_char(date_trunc('day', (c."recordedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS "localDay",
             c."entityId", c."parameterId",
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE c."decision" IS NULL)::int AS open,
             COUNT(*) FILTER (WHERE c."decision" = 'KEEP_LIVE')::int AS "keptLive",
             COUNT(*) FILTER (WHERE c."decision" = 'USE_CSV')::int AS "usedCsv",
             AVG(c."csvValue") AS "csvAvg", AVG(c."liveValue") AS "liveAvg",
             MIN(c."recordedAt") AS "from", MAX(c."recordedAt") AS "to"
      FROM "LiveImportConflict" c
      WHERE c."batchId" = ${id}
      GROUP BY 1, 2, 3, 4
      ORDER BY 1, 3, 4`;
    const series = new Map<string, SeriesSummary>(
      ((batch.summary as Summary)?.series ?? []).map((s) => [
        `${s.entityId}|${s.parameterId}`,
        s,
      ]),
    );
    return {
      ...batch,
      openConflicts: groups.reduce((s, g) => s + g.open, 0),
      conflictGroups: groups.map((g) => {
        const s = series.get(`${g.entityId}|${g.parameterId}`);
        return {
          ...g,
          tag: s?.tag ?? g.entityId,
          parameter: s?.parameter ?? g.parameterId,
          csvAvg: Number(g.csvAvg),
          liveAvg: g.liveAvg === null ? null : Number(g.liveAvg),
        };
      }),
    };
  }

  async conflicts(
    user: AuthenticatedUser,
    id: string,
    query: {
      from?: string;
      to?: string;
      entityId?: string;
      parameterId?: string;
      open?: string;
      limit?: string;
      offset?: string;
    },
  ) {
    await this.batchFor(user, id);
    const where: any = { batchId: id };
    if (query.entityId) where.entityId = query.entityId;
    if (query.parameterId) where.parameterId = query.parameterId;
    if (query.from || query.to)
      where.recordedAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lt: new Date(query.to) } : {}),
      };
    if (query.open === 'true') where.decision = null;
    const take = Math.min(1000, Math.max(1, Number(query.limit ?? 200)));
    const skip = Math.max(0, Number(query.offset ?? 0));
    const [rows, total] = await Promise.all([
      (this.prisma as any).liveImportConflict.findMany({
        where,
        orderBy: [{ recordedAt: 'asc' }],
        take,
        skip,
        omit: { replaced: true },
      }),
      (this.prisma as any).liveImportConflict.count({ where }),
    ]);
    return { total, rows: rows.map((r: any) => ({ ...r, id: String(r.id) })) };
  }

  // ------------------------------------------------------------------ review

  /**
   * Decide conflicts: KEEP_LIVE leaves the stored live values; USE_CSV
   * replaces the live values in the interval with the CSV value (the removed
   * rows are kept on the conflict so the import can be undone).
   * Select conflicts by ids, or by a filter (day range / item / parameter), or all open ones.
   */
  async resolve(user: AuthenticatedUser, id: string, dto: LiveResolveDto) {
    this.assertSuperAdmin(user);
    const batch = await this.batchFor(user, id);
    if (batch.status === 'REVERTED')
      throw new BadRequestException('This import was undone.');
    const where: any = { batchId: id, decision: null };
    if (dto.conflictIds?.length)
      where.id = { in: dto.conflictIds.map((x) => BigInt(x)) };
    if (dto.entityId) where.entityId = dto.entityId;
    if (dto.parameterId) where.parameterId = dto.parameterId;
    if (dto.from || dto.to)
      where.recordedAt = {
        ...(dto.from ? { gte: new Date(dto.from) } : {}),
        ...(dto.to ? { lt: new Date(dto.to) } : {}),
      };

    const half = (batch.intervalSeconds * 1000) / 2;
    let decided = 0;
    let replaced = 0;
    for (;;) {
      const chunk = await (this.prisma as any).liveImportConflict.findMany({
        where,
        take: 500,
        orderBy: { id: 'asc' },
      });
      if (!chunk.length) break;
      await this.prisma.$transaction(
        async (tx) => {
          for (const c of chunk) {
            if (dto.decision === 'KEEP_LIVE') {
              await (tx as any).liveImportConflict.update({
                where: { id: c.id },
                data: { decision: 'KEEP_LIVE', decidedAt: new Date() },
              });
              continue;
            }
            const at = c.recordedAt.getTime();
            const old = await tx.$queryRaw<any[]>`
              DELETE FROM "LiveData"
              WHERE "entityId" = ${c.entityId} AND "parameterId" = ${c.parameterId}
                AND "recordedAt" >= ${new Date(at - half)} AND "recordedAt" < ${new Date(at + half)}
              RETURNING "recordedAt", "value", "quality", "source"::text AS "source", "importBatchId"`;
            await tx.liveData.create({
              data: {
                buildingId: batch.buildingId,
                entityType: c.entityType,
                entityId: c.entityId,
                deviceId: c.entityType === 'DEVICE' ? c.entityId : null,
                equipmentId: c.entityType === 'EQUIPMENT' ? c.entityId : null,
                parameterId: c.parameterId,
                recordedAt: c.recordedAt,
                value: c.csvValue,
                quality: 'GOOD',
                source: 'API',
                importBatchId: id,
              } as any,
            });
            replaced += old.length;
            await (tx as any).liveImportConflict.update({
              where: { id: c.id },
              data: {
                decision: 'USE_CSV',
                decidedAt: new Date(),
                replaced: old.map((o) => ({
                  recordedAt: o.recordedAt.toISOString(),
                  value: o.value,
                  quality: o.quality,
                  source: o.source,
                  importBatchId: o.importBatchId,
                })),
              },
            });
          }
        },
        { timeout: 120_000 },
      );
      decided += chunk.length;
    }
    await (this.prisma as any).liveImportBatch.update({
      where: { id },
      data: {
        ...(dto.decision === 'USE_CSV'
          ? { replacedRows: { increment: decided } }
          : { keptRows: { increment: decided } }),
        reviewedById: user.id,
        reviewedAt: new Date(),
      },
    });
    if (dto.decision === 'USE_CSV' && decided)
      await this.latestValues.rebuild(batch.buildingId, 'LIVE');
    const result = await this.finish(id);
    return { decided, replacedLiveRows: replaced, batch: result };
  }

  /** Marks a batch without conflicts as checked by a super admin. */
  async approve(user: AuthenticatedUser, id: string) {
    this.assertSuperAdmin(user);
    await this.batchFor(user, id);
    await (this.prisma as any).liveImportBatch.update({
      where: { id },
      data: { reviewedById: user.id, reviewedAt: new Date() },
    });
    return this.finish(id);
  }

  /** Undo: delete rows written by the batch and restore live rows it replaced. */
  async revert(user: AuthenticatedUser, id: string) {
    this.assertSuperAdmin(user);
    const batch = await this.batchFor(user, id);
    if (batch.status === 'REVERTED')
      throw new BadRequestException('Already undone.');
    const from = new Date(
      (batch.fromAt?.getTime() ?? 0) - batch.intervalSeconds * 1000,
    );
    const to = new Date(
      (batch.toAt?.getTime() ?? Date.now()) + batch.intervalSeconds * 1000,
    );
    let deleted = 0;
    let restored = 0;
    await this.prisma.$transaction(
      async (tx) => {
        deleted = await tx.$executeRaw`
          DELETE FROM "LiveData"
          WHERE "buildingId" = ${batch.buildingId} AND "recordedAt" >= ${from} AND "recordedAt" <= ${to}
            AND "importBatchId" = ${id}`;
        const used = await (tx as any).liveImportConflict.findMany({
          where: { batchId: id, decision: 'USE_CSV' },
          select: {
            entityType: true,
            entityId: true,
            parameterId: true,
            replaced: true,
          },
        });
        const rows: any[] = [];
        for (const c of used)
          for (const r of (c.replaced as any[]) ?? [])
            rows.push({
              buildingId: batch.buildingId,
              entityType: c.entityType,
              entityId: c.entityId,
              deviceId: c.entityType === 'DEVICE' ? c.entityId : null,
              equipmentId: c.entityType === 'EQUIPMENT' ? c.entityId : null,
              parameterId: c.parameterId,
              recordedAt: new Date(r.recordedAt),
              value: r.value,
              quality: r.quality ?? 'GOOD',
              source: r.source ?? 'API',
              importBatchId: r.importBatchId ?? null,
            });
        for (let i = 0; i < rows.length; i += 5000)
          restored += (
            await tx.liveData.createMany({
              data: rows.slice(i, i + 5000),
              skipDuplicates: true,
            })
          ).count;
        await (tx as any).liveImportBatch.update({
          where: { id },
          data: {
            status: 'REVERTED',
            reviewedById: user.id,
            reviewedAt: new Date(),
          },
        });
      },
      { timeout: 300_000 },
    );
    await this.latestValues.rebuild(batch.buildingId, 'LIVE');
    return { deleted, restored };
  }
}
