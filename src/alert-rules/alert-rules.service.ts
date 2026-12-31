import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService, isSuperAdmin, ROLE_NAMES } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { parseSchedule } from './alert-schedule';

/*
 * Alert rules: imported from the client's Alert Rules form (Excel / CSV, one
 * row per alert) or added one by one. Raised alerts (AlertEvent) are listed,
 * acknowledged and closed here; AlertEngineService raises and clears them.
 */

export const CONDITIONS = ['ABOVE', 'BELOW', 'OUTSIDE', 'CHANGE', 'NO_DATA', 'PREDICTED'] as const;
export const SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
const OPEN = ['ACTIVE', 'ACKNOWLEDGED', 'CLEARED'];

type RuleInput = {
  name: string;
  floorText: string | null;
  roomText: string | null;
  target: string;
  parameter: string;
  condition: string;
  threshold: number | null;
  thresholdHigh: number | null;
  changeWindowMin: number | null;
  durationMin: number;
  schedule: string | null;
  severity: string;
  message: string;
  notify: string | null;
};

const key = (header: string) => header.toLowerCase().replace(/[^a-z]/g, '');
const pick = (row: Record<string, unknown>, ...names: string[]) => {
  for (const [header, value] of Object.entries(row)) {
    const k = key(header);
    if (names.some((n) => k === n || k.startsWith(n))) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
  }
  return '';
};
const numbers = (text: string) => (text.replace(/,/g, '').match(/[-+±]?\d+(\.\d+)?/g) ?? []).map((n) => Number(n.replace('±', '')));
const isAll = (text: string) => !text || /^(all|any|-|–|—|n\/a)$/i.test(text.trim()) || /^all\b/i.test(text.trim());

/** Minutes from "15 min", "1 h", "1 day", "0". */
export function parseMinutes(text: string, fallback: number) {
  const t = text.toLowerCase();
  const n = numbers(t)[0];
  if (n === undefined || !Number.isFinite(n)) return fallback;
  if (/day/.test(t)) return Math.round(n * 1440);
  if (/\bh(ou)?r?s?\b|\dh\b/.test(t)) return Math.round(n * 60);
  return Math.round(n);
}

export function parseCondition(text: string): string | null {
  const t = text.toLowerCase();
  if (/outside|range|between/.test(t)) return 'OUTSIDE';
  if (/sudden|change|rate/.test(t)) return 'CHANGE';
  if (/no data|missing|offline|stale/.test(t)) return 'NO_DATA';
  if (/predict|model|differ|deviat/.test(t)) return 'PREDICTED';
  if (/above|over|greater|higher|more|>/.test(t)) return 'ABOVE';
  if (/below|under|less|lower|</.test(t)) return 'BELOW';
  return null;
}

/** One row of the form → a rule (or a list of problems). */
export function parseRuleRow(row: Record<string, unknown>): { rule?: RuleInput; building: string; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const name = pick(row, 'alertname', 'name');
  const building = pick(row, 'building');
  const place = pick(row, 'floorroom', 'floor', 'location');
  const roomOnly = pick(row, 'room');
  const target = pick(row, 'deviceequipmentsensororlighting', 'item', 'deviceorequipment', 'device', 'equipment', 'sensor', 'lighting', 'target', 'asset');
  const parameter = pick(row, 'parameter', 'point');
  const conditionText = pick(row, 'condition');
  const thresholdText = pick(row, 'threshold', 'limit');
  const durationText = pick(row, 'mustlastfor', 'duration', 'lastfor');
  const scheduleText = pick(row, 'whenactive', 'schedule', 'active');
  const severityText = pick(row, 'severity', 'priority');
  const message = pick(row, 'messageandaction', 'message', 'action');
  const notify = pick(row, 'notify', 'recipients', 'email');

  if (!name) errors.push('Alert name is missing.');
  if (!target) errors.push('Item (device, equipment, sensor or lighting) is missing.');
  if (!parameter) errors.push('Parameter is missing.');
  const condition = parseCondition(conditionText);
  if (!condition) errors.push(`Condition "${conditionText}" is not one of Above, Below, Outside range, Sudden change, No data, Differs from predicted.`);

  const nums = numbers(thresholdText);
  let threshold: number | null = nums[0] ?? null;
  let thresholdHigh: number | null = null;
  let changeWindowMin: number | null = null;
  if (condition === 'OUTSIDE') {
    if (nums.length < 2) errors.push('Outside range needs two values, low–high (e.g. 18–24).');
    else [threshold, thresholdHigh] = [Math.min(nums[0], Math.abs(nums[1])), Math.max(nums[0], Math.abs(nums[1]))];
  } else if (condition === 'CHANGE') {
    threshold = nums[0] !== undefined ? Math.abs(nums[0]) : null;
    const within = thresholdText.toLowerCase().match(/in\s+(.+)$/);
    changeWindowMin = within ? parseMinutes(within[1], 15) : 15;
  } else if (condition === 'NO_DATA') {
    threshold = thresholdText ? parseMinutes(thresholdText, 30) : 30;
  } else if (condition === 'PREDICTED') {
    threshold = nums[0] !== undefined ? Math.abs(nums[0]) : null;
  }
  if (condition && condition !== 'NO_DATA' && (threshold === null || !Number.isFinite(threshold)))
    errors.push(`Threshold "${thresholdText}" has no number.`);

  const durationMin = parseMinutes(durationText, condition === 'NO_DATA' ? 0 : 15);
  const schedule = !scheduleText || /^always|24\/7$/i.test(scheduleText) ? null : scheduleText;
  if (schedule && !parseSchedule(schedule)) warnings.push(`"When active" (${schedule}) was not understood; the rule will be checked always.`);

  const sev = severityText.toUpperCase();
  const severity = SEVERITIES.find((s) => sev.startsWith(s.slice(0, 4))) ?? 'WARNING';
  if (severityText && !SEVERITIES.some((s) => sev.startsWith(s.slice(0, 4)))) warnings.push(`Severity "${severityText}" not understood; set to Warning.`);

  let floorText: string | null = null;
  let roomText: string | null = null;
  if (place) {
    const [f, r] = place.split('/').map((p) => p.trim());
    floorText = isAll(f) ? null : f;
    roomText = r && !isAll(r) ? r : null;
  }
  if (roomOnly && !isAll(roomOnly)) roomText = roomOnly;

  if (errors.length) return { building, errors, warnings };
  return {
    building,
    errors,
    warnings,
    rule: {
      name,
      floorText,
      roomText,
      target,
      parameter,
      condition: condition!,
      threshold,
      thresholdHigh,
      changeWindowMin,
      durationMin,
      schedule,
      severity,
      message: message || name,
      notify: notify && !/dashboard only/i.test(notify) ? notify : null,
    },
  };
}

@Injectable()
export class AlertRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  private assertManager(user: AuthenticatedUser) {
    if (!isSuperAdmin(user) && user.roleName !== ROLE_NAMES.ORGANIZATION_ADMIN)
      throw new ForbiddenException('Only organization admins and super admins can change alert rules.');
  }

  async list(user: AuthenticatedUser, buildingId: string) {
    await this.tenancy.assertBuilding(user, buildingId);
    const rules = await this.prisma.alertRule.findMany({ where: { buildingId }, orderBy: [{ severity: 'asc' }, { name: 'asc' }] });
    const open = await this.prisma.alertEvent.groupBy({ by: ['ruleId'], where: { buildingId, status: { in: ['ACTIVE', 'ACKNOWLEDGED'] } }, _count: { _all: true } });
    const counts = new Map(open.map((o) => [o.ruleId, o._count._all]));
    return rules.map((r) => ({ ...r, openAlerts: counts.get(r.id) ?? 0 }));
  }

  /**
   * Import the form. Rows name a building (or "All buildings"); blank = the
   * selected building. replace = delete this building's rules first.
   */
  async import(user: AuthenticatedUser, buildingId: string, rows: Record<string, unknown>[], replace: boolean, dryRun: boolean) {
    this.assertManager(user);
    const selected = await this.tenancy.assertBuilding(user, buildingId);
    if (!Array.isArray(rows) || !rows.length) throw new BadRequestException('The file has no rows.');
    if (rows.length > 2000) throw new BadRequestException('At most 2000 rules per file.');
    const buildings = await this.prisma.building.findMany({
      where: { AND: [this.tenancy.buildingWhere(user), { organizationId: selected.organizationId }] },
      select: { id: true, name: true },
    });
    const byName = (text: string) => {
      const t = text.trim().toLowerCase();
      return buildings.filter((b) => b.name.toLowerCase() === t || b.name.toLowerCase().split(/\s+/)[0] === t);
    };

    const report: { row: number; name: string; buildings: string[]; errors: string[]; warnings: string[] }[] = [];
    const toCreate: (RuleInput & { buildingId: string })[] = [];
    rows.forEach((row, index) => {
      const parsed = parseRuleRow(row);
      let targets: { id: string; name: string }[] = [];
      if (!parsed.building || parsed.building.toLowerCase() === buildings.find((b) => b.id === buildingId)?.name.toLowerCase()) targets = buildings.filter((b) => b.id === buildingId);
      else if (/^all/i.test(parsed.building)) targets = buildings;
      else {
        targets = byName(parsed.building);
        if (!targets.length) parsed.errors.push(`Building "${parsed.building}" was not found.`);
      }
      report.push({ row: index + 2, name: parsed.rule?.name ?? pick(row, 'alertname', 'name'), buildings: targets.map((b) => b.name), errors: parsed.errors, warnings: parsed.warnings });
      if (parsed.rule && !parsed.errors.length) for (const b of targets) toCreate.push({ ...parsed.rule, buildingId: b.id });
    });

    const failed = report.filter((r) => r.errors.length).length;
    if (!dryRun && toCreate.length) {
      await this.prisma.$transaction(async (tx) => {
        if (replace) await tx.alertRule.deleteMany({ where: { buildingId: { in: [...new Set(toCreate.map((r) => r.buildingId))] } } });
        await tx.alertRule.createMany({ data: toCreate.map((r) => ({ ...r, organizationId: selected.organizationId })) });
      });
    }
    return { dryRun, rows: rows.length, rulesCreated: dryRun ? 0 : toCreate.length, rulesReady: toCreate.length, failed, report };
  }

  private async ownRule(user: AuthenticatedUser, id: string) {
    const rule = await this.prisma.alertRule.findUnique({ where: { id } });
    if (!rule) throw new NotFoundException('Alert rule not found.');
    await this.tenancy.assertBuilding(user, rule.buildingId);
    return rule;
  }

  async update(user: AuthenticatedUser, id: string, body: Record<string, unknown>) {
    this.assertManager(user);
    await this.ownRule(user, id);
    const data: Record<string, unknown> = {};
    if (typeof body.isActive === 'boolean') data.isActive = body.isActive;
    if (typeof body.message === 'string' && body.message.trim()) data.message = body.message.trim().slice(0, 500);
    if (typeof body.notify === 'string') data.notify = body.notify.trim() || null;
    if (typeof body.severity === 'string' && (SEVERITIES as readonly string[]).includes(body.severity)) data.severity = body.severity;
    if (body.threshold !== undefined) data.threshold = body.threshold === null ? null : Number(body.threshold);
    if (body.thresholdHigh !== undefined) data.thresholdHigh = body.thresholdHigh === null ? null : Number(body.thresholdHigh);
    if (body.durationMin !== undefined) data.durationMin = Math.max(0, Math.round(Number(body.durationMin) || 0));
    return this.prisma.alertRule.update({ where: { id }, data });
  }

  async remove(user: AuthenticatedUser, id: string) {
    this.assertManager(user);
    await this.ownRule(user, id);
    await this.prisma.alertRule.delete({ where: { id } });
    return { deleted: true };
  }

  // ------------------------------------------------------------------ events

  /**
   * status: open | closed | history (closed, or back to normal) | all.
   * from / to (ISO): alerts that were going on at any time in that period.
   */
  async events(user: AuthenticatedUser, buildingId: string, status: string, limit: number, fromInput?: string, toInput?: string) {
    await this.tenancy.assertBuilding(user, buildingId);
    const from = fromInput ? new Date(fromInput) : null;
    const to = toInput ? new Date(toInput) : null;
    const period =
      from && to && !Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime())
        ? { startedAt: { lt: to }, OR: [{ closedAt: null, clearedAt: null }, { closedAt: { gte: from } }, { clearedAt: { gte: from } }] }
        : {};
    const byStatus =
      status === 'open'
        ? { status: { in: OPEN } }
        : status === 'closed'
          ? { status: 'CLOSED' }
          : status === 'history'
            ? { status: { in: ['CLOSED', 'CLEARED'] } }
            : {};
    return this.prisma.alertEvent.findMany({
      where: { buildingId, ...byStatus, ...period },
      orderBy: [{ startedAt: 'desc' }],
      take: Math.min(Math.max(limit || 200, 1), 1000),
      include: { rule: { select: { name: true, condition: true, durationMin: true, threshold: true, thresholdHigh: true } } },
    });
  }

  /**
   * The chart of one alert: the item's readings of that parameter from a while before it
   * started to a while after it ended (or now), live and Baseline model, per 15 minutes
   * for short alerts and per hour for long ones, plus the rule's limit(s).
   */
  async eventSeries(user: AuthenticatedUser, id: string) {
    const event = await this.ownEvent(user, id);
    const rule = await this.prisma.alertRule.findUnique({ where: { id: event.ruleId }, select: { name: true, condition: true, threshold: true, thresholdHigh: true } });
    const end = event.closedAt ?? event.clearedAt ?? new Date();
    const length = Math.max(end.getTime() - event.startedAt.getTime(), 3_600_000);
    const pad = Math.min(Math.max(length, 6 * 3_600_000), 3 * 86_400_000);
    const from = new Date(event.startedAt.getTime() - pad);
    const to = new Date(Math.min(end.getTime() + pad, Date.now()));
    const step = to.getTime() - from.getTime() > 3 * 86_400_000 ? 3600 : 900;
    const parameter = event.parameterName
      ? await this.prisma.parameter.findFirst({ where: { name: { equals: event.parameterName, mode: 'insensitive' } }, select: { id: true, name: true, unit: true } })
      : null;
    let points: { t: Date; live: number | null; model: number | null }[] = [];
    if (event.entityId && parameter) {
      const rows = await this.prisma.$queryRaw<{ t: Date; kind: string; v: number }[]>`
        SELECT to_timestamp(floor(extract(epoch FROM x."recordedAt") / ${step}) * ${step}) AT TIME ZONE 'UTC' AS t, x.kind, AVG(x."value")::float AS v
        FROM (
          SELECT l."recordedAt", l."value", 'LIVE'::text AS kind FROM "LiveData" l
          WHERE l."entityId" = ${event.entityId} AND l."parameterId" = ${parameter.id} AND l."recordedAt" >= ${from} AND l."recordedAt" < ${to}
          UNION ALL
          SELECT p."recordedAt", p."value", 'MODEL'::text FROM "PredictedData" p
          WHERE p."entityId" = ${event.entityId} AND p."parameterId" = ${parameter.id} AND p."recordedAt" >= ${from} AND p."recordedAt" < ${to}
        ) x
        GROUP BY 1, 2 ORDER BY 1`;
      const map = new Map<number, { t: Date; live: number | null; model: number | null }>();
      for (const r of rows) {
        const t = new Date(r.t);
        const e = map.get(t.getTime()) ?? { t, live: null, model: null };
        if (r.kind === 'LIVE') e.live = r.v;
        else e.model = r.v;
        map.set(t.getTime(), e);
      }
      points = [...map.values()].sort((a, b) => a.t.getTime() - b.t.getTime());
    }
    return {
      event: { id: event.id, startedAt: event.startedAt, endedAt: event.closedAt ?? event.clearedAt, status: event.status },
      parameter: parameter ?? (event.parameterName ? { id: null, name: event.parameterName, unit: event.unit } : null),
      rule,
      stepSeconds: step,
      from,
      to,
      points,
    };
  }

  async counts(user: AuthenticatedUser, buildingId: string) {
    await this.tenancy.assertBuilding(user, buildingId);
    const rows = await this.prisma.alertEvent.groupBy({ by: ['status', 'severity'], where: { buildingId, status: { in: OPEN } }, _count: { _all: true } });
    const sum = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).reduce((a, r) => a + r._count._all, 0);
    return {
      active: sum((r) => r.status === 'ACTIVE'),
      acknowledged: sum((r) => r.status === 'ACKNOWLEDGED'),
      cleared: sum((r) => r.status === 'CLEARED'),
      critical: sum((r) => r.status === 'ACTIVE' && r.severity === 'CRITICAL'),
      rules: await this.prisma.alertRule.count({ where: { buildingId, isActive: true } }),
    };
  }

  private async ownEvent(user: AuthenticatedUser, id: string) {
    const event = await this.prisma.alertEvent.findUnique({ where: { id } });
    if (!event) throw new NotFoundException('Alert not found.');
    await this.tenancy.assertBuilding(user, event.buildingId);
    return event;
  }

  private stamp(user: AuthenticatedUser) {
    return `${user.name ?? user.email} (${user.email})`;
  }

  private addNote(old: string | null, user: AuthenticatedUser, note?: string) {
    if (!note?.trim()) return old;
    const line = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC – ${user.name ?? user.email}: ${note.trim().slice(0, 1000)}`;
    return old ? `${old}\n${line}` : line;
  }

  async acknowledge(user: AuthenticatedUser, id: string, note?: string) {
    const event = await this.ownEvent(user, id);
    if (event.status === 'CLOSED') throw new BadRequestException('This alert is already closed.');
    return this.prisma.alertEvent.update({
      where: { id },
      data: {
        status: event.status === 'ACTIVE' ? 'ACKNOWLEDGED' : event.status,
        acknowledgedAt: event.acknowledgedAt ?? new Date(),
        acknowledgedBy: event.acknowledgedBy ?? this.stamp(user),
        note: this.addNote(event.note, user, note),
      },
    });
  }

  async close(user: AuthenticatedUser, id: string, note?: string) {
    const event = await this.ownEvent(user, id);
    if (event.status === 'CLOSED') return event;
    return this.prisma.alertEvent.update({
      where: { id },
      data: { status: 'CLOSED', closedAt: new Date(), closedBy: this.stamp(user), note: this.addNote(event.note, user, note) },
    });
  }

  async comment(user: AuthenticatedUser, id: string, note: string) {
    const event = await this.ownEvent(user, id);
    if (!note?.trim()) throw new BadRequestException('Write a comment.');
    return this.prisma.alertEvent.update({ where: { id }, data: { note: this.addNote(event.note, user, note) } });
  }
}
