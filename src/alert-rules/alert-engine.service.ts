import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EnergyService } from '../analytics/energy.service';
import { AlertMailerService } from './alert-mailer.service';
import { isActiveNow } from './alert-schedule';

/*
 * Checks every active alert rule against the live data (default every 5
 * minutes: ALERTS_INTERVAL_MIN; ALERTS_ENABLED=false switches it off).
 *
 * For each rule: find the items (tag, equipment type or building total) and
 * parameters it covers, read the recent live readings, and
 *   - condition true for the whole duration → raise an alert (once; it stays
 *     open until a person closes it) and email the Notify list,
 *   - condition false again → mark the open alert Cleared.
 * Critical alerts that nobody acknowledged are emailed again every 60 minutes.
 */

type Rule = Prisma.AlertRuleGetPayload<object>;
type Entity = { id: string; kind: 'DEVICE' | 'EQUIPMENT' | 'SENSOR' | 'LIGHTING'; tag: string; name: string | null; type: string; floor: string; floorNo: number; room: string; roomName: string };
type Param = { id: string; name: string; unit: string | null };
type Check = { entity: Entity | null; param: Param | null; fired: boolean; value: number | null; known: boolean };

const MIN = 60_000;
const REPEAT_CRITICAL_MIN = 60;
const norm = (t: string) => t.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

@Injectable()
export class AlertEngineService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AlertEngineService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly energy: EnergyService,
    private readonly mailer: AlertMailerService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if ((this.config.get<string>('ALERTS_ENABLED') ?? 'true').toLowerCase() === 'false') return;
    const every = Math.max(1, Number(this.config.get<string>('ALERTS_INTERVAL_MIN') ?? 5)) * MIN;
    this.timer = setInterval(() => void this.runAll(), every);
    setTimeout(() => void this.runAll(), 30_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  get status() {
    return {
      engineEnabled: (this.config.get<string>('ALERTS_ENABLED') ?? 'true').toLowerCase() !== 'false',
      intervalMin: Math.max(1, Number(this.config.get<string>('ALERTS_INTERVAL_MIN') ?? 5)),
      emailConfigured: this.mailer.configured,
    };
  }

  async runAll() {
    if (this.running) return;
    this.running = true;
    try {
      const buildings = await this.prisma.alertRule.findMany({ where: { isActive: true }, select: { buildingId: true }, distinct: ['buildingId'] });
      for (const b of buildings) await this.runBuilding(b.buildingId).catch((e) => this.logger.warn(`Alert check failed for ${b.buildingId}: ${(e as Error).message}`));
    } finally {
      this.running = false;
    }
  }

  /** Checks one building's rules now. Returns what happened. */
  async runBuilding(buildingId: string, now = new Date()) {
    const building = await this.prisma.building.findUnique({ where: { id: buildingId }, select: { id: true, name: true, timezone: true, organizationId: true } });
    if (!building) return { checked: 0, raised: 0, cleared: 0 };
    const rules = await this.prisma.alertRule.findMany({ where: { buildingId, isActive: true } });
    if (!rules.length) return { checked: 0, raised: 0, cleared: 0 };
    const timeZone = building.timezone || 'Asia/Dubai';
    const entities = await this.entities(buildingId);
    const params = await this.prisma.$queryRaw<Param[]>`
      SELECT DISTINCT p."id", p."name", p."unit" FROM "LatestValue" l JOIN "Parameter" p ON p."id" = l."parameterId"
      WHERE l."buildingId" = ${buildingId}`;

    let raised = 0;
    let cleared = 0;
    let checked = 0;
    for (const rule of rules) {
      if (!isActiveNow(rule.schedule, timeZone, now)) continue;
      checked += 1;
      const checks = await this.evaluate(rule, buildingId, entities, params, now);
      for (const c of checks) {
        const result = await this.apply(rule, building, c, now);
        if (result === 'raised') raised += 1;
        if (result === 'cleared') cleared += 1;
      }
    }
    return { checked, raised, cleared };
  }

  // ------------------------------------------------------------- targets

  private async entities(buildingId: string): Promise<Entity[]> {
    return this.prisma.$queryRaw<Entity[]>`
      SELECT x."id", x.kind, x."tag", x."name", x.type, f."name" AS floor, f."floorNumber" AS "floorNo", r."roomNumber" AS room, r."name" AS "roomName"
      FROM (
        SELECT d."id", 'DEVICE' AS kind, d."tag", d."name", t."name" AS type, d."roomId" FROM "Device" d JOIN "DeviceType" t ON t."id" = d."deviceTypeId" WHERE d."isActive" = true
        UNION ALL
        SELECT e."id", 'EQUIPMENT', e."tag", e."name", t."name", e."roomId" FROM "Equipment" e JOIN "EquipmentType" t ON t."id" = e."equipmentTypeId" WHERE e."isActive" = true
        UNION ALL
        -- Sensors and lighting can have alert rules too ("All Room Temperature", "RT-01", "L1-C.0.01").
        SELECT s."id", 'SENSOR', s."tag", s."name", s."type", s."roomId" FROM "Sensor" s
        UNION ALL
        SELECT li."id", 'LIGHTING', COALESCE(li."tag", l."tag" || '-' || rr."roomNumber"), COALESCE(li."name", l."name"), 'Lighting ' || l."name", li."roomId"
        FROM "LightingInstallation" li JOIN "Lighting" l ON l."id" = li."lightingId" JOIN "Room" rr ON rr."id" = li."roomId"
      ) x
      JOIN "Room" r ON r."id" = x."roomId" JOIN "Floor" f ON f."id" = r."floorId"
      WHERE f."buildingId" = ${buildingId}`;
  }

  /** Items a rule covers: tags named in it, else an equipment / device type ("all AHUs"). */
  private targets(rule: Rule, all: Entity[]): Entity[] {
    const match = (a: string, b: string) => {
      const x = norm(a);
      const y = norm(b);
      return !!x && !!y && (x === y || x.split(' ').includes(y) || y.startsWith(x));
    };
    let list = all;
    if (rule.floorText) list = list.filter((e) => match(e.floor, rule.floorText!) || String(e.floorNo) === rule.floorText!.replace(/\D/g, '') || norm(e.floor) === norm(rule.floorText!));
    if (rule.roomText && !/^all\b/i.test(rule.roomText)) list = list.filter((e) => norm(e.room) === norm(rule.roomText!) || norm(e.roomName) === norm(rule.roomText!));

    const text = rule.target.toLowerCase();
    const tags = list.filter((e) => new RegExp(`(^|[^a-z0-9-])${e.tag.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9-])`).test(text));
    if (tags.length) return tags;
    const word = norm(rule.target.replace(/^\s*all\s+/i, '')).replace(/(?<=\w{3})s$/, '').replace(/ sensor$| meter$/, (m) => m);
    if (!word) return [];
    return list.filter((e) => norm(e.type).includes(word) || word.includes(norm(e.type)) || norm(e.tag).startsWith(word.replace(/ /g, '')) || norm(e.name ?? '').includes(word));
  }

  private paramsFor(rule: Rule, params: Param[]) {
    const want = norm(rule.parameter);
    const words = want.split(' ').filter(Boolean);
    const exact = params.filter((p) => norm(p.name) === want);
    if (exact.length) return exact;
    return params.filter((p) => {
      const n = norm(p.name);
      return n.includes(want) || words.every((w) => n.includes(w));
    });
  }

  // ----------------------------------------------------------- evaluation

  private async evaluate(rule: Rule, buildingId: string, all: Entity[], params: Param[], now: Date): Promise<Check[]> {
    if (/building total|whole building|^building$/i.test(rule.target.trim())) return [await this.buildingTotal(rule, buildingId, now)];

    const entities = this.targets(rule, all);
    const ps = this.paramsFor(rule, params);
    if (!entities.length || !ps.length) return [];
    const ids = entities.map((e) => e.id);
    const pIds = ps.map((p) => p.id);
    const byEntity = new Map(entities.map((e) => [e.id, e]));
    const byParam = new Map(ps.map((p) => [p.id, p]));

    if (rule.condition === 'NO_DATA') {
      const rows = await this.prisma.$queryRaw<{ entityId: string; parameterId: string; recordedAt: Date }[]>`
        SELECT l."entityId", l."parameterId", l."recordedAt" FROM "LatestValue" l
        WHERE l."buildingId" = ${buildingId} AND l."kind" = 'LIVE' AND l."entityId" IN (${Prisma.join(ids)}) AND l."parameterId" IN (${Prisma.join(pIds)})`;
      const limit = (rule.threshold ?? 30) * MIN;
      return rows.map((r) => ({
        entity: byEntity.get(r.entityId) ?? null,
        param: byParam.get(r.parameterId) ?? null,
        fired: now.getTime() - new Date(r.recordedAt).getTime() > limit,
        value: Math.round((now.getTime() - new Date(r.recordedAt).getTime()) / MIN),
        known: true,
      }));
    }

    const span = Math.max(rule.durationMin, rule.changeWindowMin ?? 0, 15) + 15;
    const since = new Date(now.getTime() - span * MIN);
    const rows = await this.prisma.$queryRaw<{ entityId: string; parameterId: string; recordedAt: Date; value: number; kind: string }[]>`
      SELECT t."entityId", t."parameterId", t."recordedAt", t."value", 'LIVE' AS kind FROM "LiveData" t
      WHERE t."buildingId" = ${buildingId} AND t."entityId" IN (${Prisma.join(ids)}) AND t."parameterId" IN (${Prisma.join(pIds)})
        AND t."recordedAt" >= ${since} AND t."recordedAt" <= ${now}
      ${rule.condition === 'PREDICTED'
        ? Prisma.sql`UNION ALL SELECT t."entityId", t."parameterId", t."recordedAt", t."value", 'PREDICTED' FROM "PredictedData" t
          WHERE t."buildingId" = ${buildingId} AND t."entityId" IN (${Prisma.join(ids)}) AND t."parameterId" IN (${Prisma.join(pIds)})
            AND t."recordedAt" >= ${since} AND t."recordedAt" <= ${now}`
        : Prisma.empty}
      ORDER BY 3`;
    const series = new Map<string, { live: { at: number; v: number }[]; predicted: { at: number; v: number }[] }>();
    for (const r of rows) {
      const k = `${r.entityId}|${r.parameterId}`;
      if (!series.has(k)) series.set(k, { live: [], predicted: [] });
      series.get(k)![r.kind === 'LIVE' ? 'live' : 'predicted'].push({ at: new Date(r.recordedAt).getTime(), v: Number(r.value) });
    }

    const out: Check[] = [];
    for (const [k, s] of series) {
      const [entityId, parameterId] = k.split('|');
      const check = this.test(rule, s.live, s.predicted, now);
      if (check) out.push({ entity: byEntity.get(entityId) ?? null, param: byParam.get(parameterId) ?? null, ...check });
    }
    return out;
  }

  /** The condition on one series. null = not enough recent data to decide. */
  private test(rule: Rule, live: { at: number; v: number }[], predicted: { at: number; v: number }[], now: Date) {
    if (!live.length) return null;
    const latest = live[live.length - 1];
    // Stale data: leave the decision to a "No data" rule.
    if (now.getTime() - latest.at > Math.max(rule.durationMin, 15) * MIN + 30 * MIN) return null;
    const windowStart = now.getTime() - rule.durationMin * MIN;
    const held = rule.durationMin > 0 ? live.filter((p) => p.at >= windowStart) : [latest];
    if (!held.length) return null;
    // The condition must cover the duration: the earliest point must be near the start of it.
    const covers = rule.durationMin === 0 || live[0].at <= windowStart + 5 * MIN;
    const t = rule.threshold ?? 0;
    const hi = rule.thresholdHigh ?? t;
    switch (rule.condition) {
      case 'ABOVE':
        return { fired: covers && held.every((p) => p.v > t), value: latest.v, known: true };
      case 'BELOW':
        return { fired: covers && held.every((p) => p.v < t), value: latest.v, known: true };
      case 'OUTSIDE':
        return { fired: covers && held.every((p) => p.v < t || p.v > hi), value: latest.v, known: true };
      case 'CHANGE': {
        const back = latest.at - (rule.changeWindowMin ?? 15) * MIN;
        const earlier = [...live].reverse().find((p) => p.at <= back);
        if (!earlier || earlier.v === 0) return null;
        const pct = ((latest.v - earlier.v) / Math.abs(earlier.v)) * 100;
        return { fired: Math.abs(pct) >= t, value: Math.round(pct * 10) / 10, known: true };
      }
      case 'PREDICTED': {
        if (!predicted.length) return null;
        const avg = (list: { v: number }[]) => list.reduce((a, p) => a + p.v, 0) / list.length;
        const pWin = predicted.filter((p) => p.at >= windowStart);
        const pv = avg(pWin.length ? pWin : predicted);
        if (!pv) return null;
        const pct = ((avg(held) - pv) / Math.abs(pv)) * 100;
        return { fired: covers && Math.abs(pct) >= t, value: Math.round(pct * 10) / 10, known: true };
      }
      default:
        return null;
    }
  }

  /** "Building total": metered energy per hour (kWh ≈ average kW) or vs the energy model. */
  private async buildingTotal(rule: Rule, buildingId: string, now: Date): Promise<Check> {
    const span = Math.max(rule.durationMin, 60);
    const from = new Date(Math.floor((now.getTime() - span * MIN) / (60 * MIN)) * 60 * MIN);
    const live = await this.energy.meteredEnergy(buildingId, from, now, 'hour', 'LIVE');
    const values = [...live.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v);
    const none: Check = { entity: null, param: null, fired: false, value: null, known: false };
    if (!values.length) return none;
    const total = values.reduce((a, v) => a + v, 0);
    const latest = values[values.length - 1];
    const t = rule.threshold ?? 0;
    if (rule.condition === 'PREDICTED') {
      const model = await this.energy.scenarioEnergy(buildingId, 'PROPOSED', from, now, 'hour');
      const m = [...model.values()].reduce((a, v) => a + v, 0);
      if (!m) return none;
      const pct = ((total - m) / m) * 100;
      return { ...none, fired: Math.abs(pct) >= t, value: Math.round(pct * 10) / 10, known: true };
    }
    if (rule.condition === 'ABOVE') return { ...none, fired: values.every((v) => v > t), value: latest, known: true };
    if (rule.condition === 'BELOW') return { ...none, fired: values.every((v) => v < t), value: latest, known: true };
    if (rule.condition === 'OUTSIDE') return { ...none, fired: values.every((v) => v < t || v > (rule.thresholdHigh ?? t)), value: latest, known: true };
    return none;
  }

  // ------------------------------------------------------------ lifecycle

  private limitText(rule: Rule) {
    const t = rule.threshold;
    switch (rule.condition) {
      case 'ABOVE':
        return `above ${t}`;
      case 'BELOW':
        return `below ${t}`;
      case 'OUTSIDE':
        return `outside ${t}–${rule.thresholdHigh}`;
      case 'CHANGE':
        return `change of ${t} % in ${rule.changeWindowMin ?? 15} min`;
      case 'NO_DATA':
        return `no data for ${t} min`;
      case 'PREDICTED':
        return `${t} % from predicted`;
      default:
        return '';
    }
  }

  private async apply(rule: Rule, building: { id: string; name: string; organizationId: string }, c: Check, now: Date) {
    if (!c.known) return null;
    const entityId = c.entity?.id ?? null;
    const parameterName = c.param?.name ?? rule.parameter;
    const open = await this.prisma.alertEvent.findFirst({
      where: { ruleId: rule.id, entityId, parameterName, status: { in: ['ACTIVE', 'ACKNOWLEDGED', 'CLEARED'] } },
      orderBy: { startedAt: 'desc' },
    });

    if (!c.fired) {
      if (open && open.status !== 'CLEARED') {
        await this.prisma.alertEvent.update({ where: { id: open.id }, data: { status: 'CLEARED', clearedAt: now, value: c.value } });
        return 'cleared';
      }
      return null;
    }

    if (open) {
      const reopen = open.status === 'CLEARED';
      const repeat = open.status === 'ACTIVE' && rule.severity === 'CRITICAL' && (!open.emailedAt || now.getTime() - open.emailedAt.getTime() >= REPEAT_CRITICAL_MIN * MIN);
      const updated = await this.prisma.alertEvent.update({
        where: { id: open.id },
        data: { lastSeenAt: now, value: c.value, ...(reopen ? { status: open.acknowledgedAt ? 'ACKNOWLEDGED' : 'ACTIVE', clearedAt: null } : {}) },
      });
      if (repeat) await this.notify(rule, building, updated, true);
      return reopen ? 'raised' : null;
    }

    const unit = rule.condition === 'NO_DATA' ? 'min without data' : rule.condition === 'CHANGE' || rule.condition === 'PREDICTED' ? '%' : c.param?.unit ?? null;
    const event = await this.prisma.alertEvent.create({
      data: {
        ruleId: rule.id,
        buildingId: building.id,
        entityType: c.entity?.kind ?? null,
        entityId,
        entityTag: c.entity ? c.entity.tag : 'Building total',
        location: c.entity ? `${c.entity.floor} / ${c.entity.room}` : null,
        parameterName,
        unit,
        severity: rule.severity,
        value: c.value,
        limitText: this.limitText(rule),
        message: rule.message,
        startedAt: now,
        lastSeenAt: now,
      },
    });
    await this.notify(rule, building, event, false);
    return 'raised';
  }

  // --------------------------------------------------------------- email

  private async recipients(rule: Rule, building: { id: string; organizationId: string }) {
    const text = rule.notify ?? '';
    if (!text.trim()) return [];
    const emails: string[] = [...(text.match(/[^\s,;<>()]+@[^\s,;<>()]+\.[^\s,;<>()]+/g) ?? [])];
    if (/org(anization)?\s*admins?/i.test(text)) {
      const admins = await this.prisma.user.findMany({
        where: { organizationId: building.organizationId, isActive: true, role: { name: 'ORGANIZATION_ADMIN' } },
        select: { email: true },
      });
      emails.push(...admins.map((a) => a.email));
    }
    if (/users?\s+of\s+the\s+building|building\s+users|all\s+users/i.test(text)) {
      const users = await this.prisma.user.findMany({
        where: { organizationId: building.organizationId, isActive: true, role: { name: 'USER' }, buildings: { some: { buildingId: building.id } } },
        select: { email: true },
      });
      emails.push(...users.map((u) => u.email));
    }
    return emails;
  }

  private async notify(rule: Rule, building: { id: string; name: string; organizationId: string }, event: { id: string; entityTag: string | null; location: string | null; parameterName: string | null; value: number | null; unit: string | null; limitText: string | null; startedAt: Date }, reminder: boolean) {
    if (!this.mailer.configured) return;
    const to = await this.recipients(rule, building);
    if (!to.length) return;
    const sev = rule.severity.charAt(0) + rule.severity.slice(1).toLowerCase();
    const what = `${event.entityTag ?? ''}${event.parameterName ? ` · ${event.parameterName}` : ''}`;
    const subject = `${reminder ? 'Reminder – ' : ''}[${sev}] ${rule.name} – ${building.name}`;
    const value = event.value === null ? '—' : `${event.value}${event.unit ? ` ${event.unit}` : ''}`;
    const link = this.mailer.appUrl ? `${this.mailer.appUrl}/alerts` : '';
    const lines = [
      `${sev} alert: ${rule.name}`,
      `Building: ${building.name}`,
      `Item: ${what}${event.location ? ` (${event.location})` : ''}`,
      `Value: ${value} (limit: ${event.limitText ?? '—'})`,
      `Since: ${event.startedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
      '',
      rule.message,
      ...(reminder ? ['', 'This critical alert has not been acknowledged yet.'] : []),
      ...(link ? ['', `Open the dashboard: ${link}`] : []),
    ];
    const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
    const color = rule.severity === 'CRITICAL' ? '#b91c1c' : rule.severity === 'WARNING' ? '#b45309' : '#0f766e';
    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2937">
<p style="margin:0 0 12px"><span style="background:${color};color:#fff;border-radius:4px;padding:2px 8px;font-weight:600">${esc(sev)}</span> <strong>${esc(rule.name)}</strong></p>
<table style="border-collapse:collapse">${[
      ['Building', building.name],
      ['Item', `${what}${event.location ? ` (${event.location})` : ''}`],
      ['Value', `${value} (limit: ${event.limitText ?? '—'})`],
      ['Since', `${event.startedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`],
    ]
      .map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#6b7280">${esc(k)}</td><td style="padding:2px 0">${esc(v)}</td></tr>`)
      .join('')}</table>
<p style="margin:12px 0">${esc(rule.message)}</p>${reminder ? '<p style="color:#b91c1c">This critical alert has not been acknowledged yet.</p>' : ''}${link ? `<p><a href="${esc(link)}">Open the dashboard</a></p>` : ''}</div>`;
    const sent = await this.mailer.send(to, subject, lines.join('\n'), html);
    if (sent) await this.prisma.alertEvent.update({ where: { id: event.id }, data: { emailedAt: new Date() } });
  }

  /** Test email from the Alerts page (checks the mail settings). */
  async testEmail(to: string) {
    if (!this.mailer.configured) return { sent: false, reason: 'Email is not set up (SMTP_HOST is empty in the backend settings).' };
    const ok = await this.mailer.send([to], 'Test – energy dashboard alerts', 'Alert emails from the energy dashboard are working.', '<p>Alert emails from the energy dashboard are working.</p>');
    return ok ? { sent: true } : { sent: false, reason: 'The mail server refused the message. Check SMTP settings and the backend log.' };
  }
}
