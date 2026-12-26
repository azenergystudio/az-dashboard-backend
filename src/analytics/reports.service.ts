import { BadRequestException, Injectable } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ReadingKind, tableFor } from '../readings/reading-tables';
import { EnergyService } from './energy.service';

/*
 * Reports page: one endpoint that returns ready-to-print tables (sections) for
 * a building and a date range. The frontend shows them, adds carbon (with the
 * building's emission factors) and downloads them as CSV or PDF.
 *
 *   category = all | energy | weather | device | equipment | floor | room
 *   itemId   = a device / equipment / floor / room id (optional: none = all)
 *   kind     = LIVE | PREDICTED (asset readings)
 */

export const REPORT_CATEGORIES = ['all', 'energy', 'weather', 'device', 'equipment', 'floor', 'room', 'lighting', 'sensors'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

type Cell = string | number | null;
export type ReportSection = { key: string; heading: string; note?: string; columns: string[]; rows: Cell[][] };

const DAY = 86_400_000;
const MAX_DAYS = 400;
const MAX_ROWS = 20_000;
const r2 = (v: number | null | undefined, d = 2) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(d));
const dateText = (d: Date) => d.toISOString().slice(0, 10);
const hourText = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');
const pct = (a: number | null, b: number | null) => (a && b !== null ? r2(((a - b) / a) * 100, 1) : null);

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly energy: EnergyService,
  ) {}

  async data(user: AuthenticatedUser, q: Record<string, string | undefined>) {
    const buildingId = String(q.buildingId ?? '');
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);

    const category = (REPORT_CATEGORIES as readonly string[]).includes(String(q.category))
      ? (q.category as ReportCategory)
      : 'all';
    const kind: ReadingKind = q.kind === 'PREDICTED' ? 'PREDICTED' : 'LIVE';
    const from = new Date(`${q.from}T00:00:00Z`);
    const toDay = new Date(`${q.to}T00:00:00Z`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(toDay.getTime()))
      throw new BadRequestException('Choose a start and end date.');
    const to = new Date(toDay.getTime() + DAY); // the end date is included
    if (to <= from) throw new BadRequestException('The end date must be on or after the start date.');
    const days = Math.round((to.getTime() - from.getTime()) / DAY);
    if (days > MAX_DAYS) throw new BadRequestException(`Choose at most ${MAX_DAYS} days.`);
    const itemId = q.itemId || undefined;

    const building = await this.prisma.building.findUniqueOrThrow({
      where: { id: buildingId },
      select: { id: true, name: true, grossFloorArea: true },
    });

    const sections: ReportSection[] = [];
    let item: { label: string } | null = null;

    if (category === 'all' || category === 'energy')
      sections.push(...(await this.energySections(buildingId, from, to, days)));
    if (category === 'all' || category === 'weather')
      sections.push(await this.weatherSection(buildingId, from, to, days));

    if (category === 'device' || category === 'equipment') {
      const entityType = category === 'device' ? 'DEVICE' : 'EQUIPMENT';
      if (itemId) {
        const select = {
          tag: true,
          name: true,
          room: { select: { roomNumber: true, floor: { select: { name: true, buildingId: true } } } },
        } as const;
        const where = { id: itemId, ...this.tenancy.inRoomWhere(user) };
        const asset =
          category === 'device'
            ? await this.prisma.device.findFirst({ where, select })
            : await this.prisma.equipment.findFirst({ where, select });
        if (!asset || asset.room.floor.buildingId !== buildingId)
          throw new BadRequestException('This item is not in the selected building.');
        item = {
          label: `${asset.tag}${asset.name ? ` – ${asset.name}` : ''} · ${asset.room.floor.name} / ${asset.room.roomNumber}`,
        };
        sections.push(await this.assetSeries(buildingId, kind, from, to, days, itemId, asset.tag));
        sections.push(
          await this.assetStats(buildingId, kind, from, to, { entityType, entityId: itemId }, `Summary – ${asset.tag}`),
        );
      } else {
        sections.push(
          await this.assetStats(buildingId, kind, from, to, { entityType }, category === 'device' ? 'All devices' : 'All equipment'),
        );
      }
    }

    if (category === 'floor' || category === 'room') {
      let label = category === 'floor' ? 'All floors' : 'All rooms';
      if (itemId && category === 'floor') {
        const floor = await this.prisma.floor.findFirst({
          where: { id: itemId, buildingId, ...this.tenancy.floorWhere(user) },
          select: { name: true },
        });
        if (!floor) throw new BadRequestException('This floor is not in the selected building.');
        label = `Floor ${floor.name}`;
      }
      if (itemId && category === 'room') {
        const room = await this.prisma.room.findFirst({
          where: { id: itemId, floor: { buildingId }, ...this.tenancy.roomWhere(user) },
          select: { name: true, roomNumber: true, floor: { select: { name: true } } },
        });
        if (!room) throw new BadRequestException('This room is not in the selected building.');
        label = `Room ${room.roomNumber}${room.name && room.name !== room.roomNumber ? ` – ${room.name}` : ''} (${room.floor.name})`;
      }
      if (itemId) item = { label };
      sections.push(
        await this.assetStats(buildingId, kind, from, to, category === 'floor' ? { floorId: itemId } : { roomId: itemId }, label),
      );
    }

    // Lighting and sensors: only when the building has them.
    if (category === 'all' || category === 'lighting' || category === 'floor' || category === 'room') {
      const scope = category === 'floor' && itemId ? { floorId: itemId } : category === 'room' && itemId ? { id: itemId } : {};
      const lighting = await this.lightingSection(buildingId, scope);
      if (lighting) sections.push(lighting);
    }
    if (category === 'all' || category === 'sensors' || category === 'floor' || category === 'room') {
      const scope = category === 'floor' && itemId ? { floorId: itemId } : category === 'room' && itemId ? { id: itemId } : {};
      const sensors = await this.sensorSection(buildingId, scope);
      if (sensors) sections.push(sensors);
    }

    if (category === 'all')
      sections.push(
        await this.assetStats(buildingId, kind, from, to, {}, 'Full asset list – floors, rooms, devices and equipment'),
      );

    return {
      building: { id: building.id, name: building.name, floorArea: building.grossFloorArea },
      category,
      kind,
      from: dateText(from),
      to: dateText(toDay),
      days,
      item,
      sections,
    };
  }

  /** What a building has, so pages only offer reports / charts that have data. */
  async availability(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    const room = { floor: { buildingId } };
    const [lighting, sensors, devices, equipment, live, predicted, scenarios, weather, water] = await Promise.all([
      this.prisma.lightingInstallation.count({ where: { room } }),
      this.prisma.sensor.count({ where: { room } }),
      this.prisma.device.count({ where: { room } }),
      this.prisma.equipment.count({ where: { room } }),
      this.prisma.liveData.findFirst({ where: { buildingId }, select: { id: true } }),
      this.prisma.predictedData.findFirst({ where: { buildingId }, select: { id: true } }),
      this.prisma.energyScenario.count({ where: { buildingId } }),
      this.prisma.weatherStation.count({ where: { buildingId } }),
      this.prisma.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM "AssetParameter" ap JOIN "Parameter" p ON p."id" = ap."parameterId"
        LEFT JOIN "Device" d ON d."id" = ap."deviceId" LEFT JOIN "Equipment" e ON e."id" = ap."equipmentId"
        LEFT JOIN "Room" r ON r."id" = COALESCE(d."roomId", e."roomId") LEFT JOIN "Floor" f ON f."id" = r."floorId"
        WHERE f."buildingId" = ${buildingId} AND p."name" ~* 'water' AND (p."unit" ILIKE 'l' OR p."unit" ILIKE 'm3' OR p."unit" ILIKE 'm³')`,
    ]);
    const hasEnergy = scenarios > 0 || Boolean(predicted) || Boolean(live);
    return {
      lighting,
      sensors,
      devices,
      equipment,
      energy: hasEnergy,
      water: (water[0]?.n ?? 0) > 0,
      carbon: hasEnergy || (water[0]?.n ?? 0) > 0,
      weather: weather > 0,
    };
  }

  /** Light fittings per room: wattage × quantity, and W/m² where the room area is known. */
  private async lightingSection(buildingId: string, roomScope: { id?: string; floorId?: string }): Promise<ReportSection | null> {
    const rows = await this.prisma.lightingInstallation.findMany({
      where: { room: { floor: { buildingId }, ...roomScope } },
      select: {
        quantity: true,
        lighting: { select: { tag: true, name: true, wattage: true } },
        room: { select: { roomNumber: true, name: true, area: true, floor: { select: { name: true } } } },
      },
      orderBy: [{ room: { floor: { floorNumber: 'asc' } } }, { room: { roomNumber: 'asc' } }],
    });
    if (!rows.length) return null;
    const totalW = rows.reduce((s, r) => s + r.lighting.wattage * r.quantity, 0);
    const byRoom = new Map<string, { w: number; area: number | null }>();
    for (const r of rows) {
      const key = `${r.room.floor.name}|${r.room.roomNumber}`;
      const e = byRoom.get(key) ?? { w: 0, area: r.room.area ?? null };
      e.w += r.lighting.wattage * r.quantity;
      byRoom.set(key, e);
    }
    return {
      key: 'lighting',
      heading: 'Lighting – installed fittings',
      note: `${rows.reduce((s, r) => s + r.quantity, 0)} fittings, ${r2(totalW / 1000, 2)} kW installed. W/m² uses the room area where it is set.`,
      columns: ['Floor', 'Room', 'Fitting', 'Description', 'Wattage (W)', 'Quantity', 'Total (W)', 'Room W/m²'],
      rows: rows.map((r) => {
        const room = byRoom.get(`${r.room.floor.name}|${r.room.roomNumber}`)!;
        return [
          r.room.floor.name,
          r.room.name && r.room.name !== r.room.roomNumber ? `${r.room.roomNumber} – ${r.room.name}` : r.room.roomNumber,
          r.lighting.tag,
          r.lighting.name,
          r2(r.lighting.wattage, 1),
          r.quantity,
          r2(r.lighting.wattage * r.quantity, 1),
          room.area ? r2(room.w / room.area, 2) : null,
        ];
      }),
    };
  }

  /** Sensors (type, unit, location). */
  private async sensorSection(buildingId: string, roomScope: { id?: string; floorId?: string }): Promise<ReportSection | null> {
    const rows = await this.prisma.sensor.findMany({
      where: { room: { floor: { buildingId }, ...roomScope } },
      select: { tag: true, name: true, type: true, unit: true, room: { select: { roomNumber: true, name: true, floor: { select: { name: true } } } } },
      orderBy: [{ room: { floor: { floorNumber: 'asc' } } }, { tag: 'asc' }],
    });
    if (!rows.length) return null;
    const types = [...new Set(rows.map((r) => r.type))];
    return {
      key: 'sensors',
      heading: 'Sensors',
      note: `${rows.length} sensors · ${types.join(', ')}.`,
      columns: ['Tag', 'Name', 'Type', 'Unit', 'Floor', 'Room'],
      rows: rows.map((r) => [r.tag, r.name, r.type, r.unit, r.room.floor.name, r.room.name && r.room.name !== r.room.roomNumber ? `${r.room.roomNumber} – ${r.room.name}` : r.room.roomNumber]),
    };
  }

  // ------------------------------------------------------------------ energy

  private async energySections(buildingId: string, from: Date, to: Date, days: number): Promise<ReportSection[]> {
    const bucket = days <= 2 ? 'hour' : 'day';
    const [baseline, proposed, live] = await Promise.all([
      this.energy.scenarioEnergy(buildingId, 'BASELINE', from, to, bucket),
      this.energy.scenarioEnergy(buildingId, 'PROPOSED', from, to, bucket),
      this.energy.meteredEnergy(buildingId, from, to, bucket, 'LIVE'),
    ]);
    const keys = [...new Set([...baseline.keys(), ...proposed.keys(), ...live.keys()])].sort();
    const fmt = bucket === 'hour' ? hourText : dateText;
    const rows: Cell[][] = keys.map((k) => {
      const b = baseline.get(k) ?? null;
      const p = proposed.get(k) ?? null;
      const l = live.get(k) ?? null;
      return [fmt(new Date(k)), r2(b, 1), r2(p, 1), r2(l, 1), pct(b, p), p && l !== null ? r2(((l - p) / p) * 100, 1) : null];
    });
    const sum = (m: Map<string, number>) => (m.size ? [...m.values()].reduce((a, v) => a + v, 0) : null);
    const tb = sum(baseline);
    const tp = sum(proposed);
    const tl = sum(live);
    if (rows.length)
      rows.push(['Total', r2(tb, 1), r2(tp, 1), r2(tl, 1), pct(tb, tp), tp && tl !== null ? r2(((tl - tp) / tp) * 100, 1) : null]);

    const endUses = await this.prisma.$queryRaw<{ name: string; scenario: string; kwh: number }[]>`
      SELECT u."name", s."scenarioType" AS scenario, SUM(r."value")::float AS kwh
      FROM "EnergyScenarioResult" r
      JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
      JOIN "EnergyEndUse" u ON u."id" = r."endUseId"
      WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND r."periodType" = 'HOURLY'
        AND r."recordedAt" >= ${from} AND r."recordedAt" < ${to}
      GROUP BY 1, 2 ORDER BY 1`;
    const byUse = new Map<string, { b: number | null; p: number | null }>();
    for (const row of endUses) {
      const entry = byUse.get(row.name) ?? { b: null, p: null };
      if (String(row.scenario).toUpperCase() === 'BASELINE') entry.b = Number(row.kwh);
      else entry.p = Number(row.kwh);
      byUse.set(row.name, entry);
    }
    const totalP = [...byUse.values()].reduce((a, v) => a + (v.p ?? 0), 0);
    const useRows: Cell[][] = [...byUse.entries()]
      .sort((a, b) => (b[1].p ?? 0) - (a[1].p ?? 0))
      .map(([name, v]) => [name, r2(v.b, 1), r2(v.p, 1), pct(v.b, v.p), totalP && v.p !== null ? r2((v.p / totalP) * 100, 1) : null]);

    return [
      {
        key: 'energy',
        heading: bucket === 'hour' ? 'Energy by hour' : 'Energy by day',
        note: 'Reference and Baseline (calibrated model) come from the energy model; live is measured. Savings = Baseline vs Reference; live vs model = live compared with Baseline.',
        columns: [bucket === 'hour' ? 'Hour' : 'Date', 'Reference (kWh)', 'Baseline (kWh)', 'Live (kWh)', 'Savings (%)', 'Live vs model (%)'],
        rows,
      },
      {
        key: 'end-uses',
        heading: 'Energy by end use (energy model)',
        columns: ['End use', 'Reference (kWh)', 'Baseline (kWh)', 'Savings (%)', 'Share of Baseline (%)'],
        rows: useRows,
      },
    ];
  }

  // ----------------------------------------------------------------- weather

  private async weatherSection(buildingId: string, from: Date, to: Date, days: number): Promise<ReportSection> {
    const building = await this.prisma.building.findUniqueOrThrow({ where: { id: buildingId }, select: { organizationId: true } });
    const station =
      (await this.prisma.weatherStation.findFirst({ where: { buildingId, isActive: true } })) ??
      (await this.prisma.weatherStation.findFirst({
        where: { organizationId: building.organizationId, buildingId: null, isActive: true },
      }));
    if (!station)
      return { key: 'weather', heading: 'Weather', note: 'No weather station is linked to this building.', columns: ['Date'], rows: [] };
    const bucket = days <= 2 ? 'hour' : 'day';
    const rows = await this.prisma.$queryRaw<{ bucket: Date; name: string; unit: string | null; avg: number; min: number; max: number }[]>`
      SELECT date_trunc(${bucket}::text, w."recordedAt") AS bucket, p."name", p."unit",
             AVG(w."value")::float AS avg, MIN(w."value")::float AS min, MAX(w."value")::float AS max
      FROM "WeatherReading" w JOIN "Parameter" p ON p."id" = w."parameterId"
      WHERE w."weatherStationId" = ${station.id} AND w."recordedAt" >= ${from} AND w."recordedAt" < ${to}
      GROUP BY 1, 2, 3 ORDER BY 1, 2`;
    const params = [...new Map(rows.map((r) => [r.name, r.unit])).entries()];
    const columns = [bucket === 'hour' ? 'Hour' : 'Date'];
    for (const [name, unit] of params) {
      const u = unit ? ` (${unit})` : '';
      if (bucket === 'hour') columns.push(`${name}${u}`);
      else columns.push(`${name} avg${u}`, `${name} min${u}`, `${name} max${u}`);
    }
    const byBucket = new Map<string, Map<string, (typeof rows)[number]>>();
    for (const r of rows) {
      const k = new Date(r.bucket).toISOString();
      if (!byBucket.has(k)) byBucket.set(k, new Map());
      byBucket.get(k)!.set(r.name, r);
    }
    const fmt = bucket === 'hour' ? hourText : dateText;
    const out: Cell[][] = [...byBucket.entries()].map(([k, m]) => [
      fmt(new Date(k)),
      ...params.flatMap(([name]) => {
        const r = m.get(name);
        return bucket === 'hour' ? [r2(r?.avg, 1)] : [r2(r?.avg, 1), r2(r?.min, 1), r2(r?.max, 1)];
      }),
    ]);
    return { key: 'weather', heading: `Weather – ${station.name}`, columns, rows: out };
  }

  // ------------------------------------------------------------------ assets

  /** One row per item and parameter: where it is, average, minimum, maximum, latest value. */
  private async assetStats(
    buildingId: string,
    kind: ReadingKind,
    from: Date,
    to: Date,
    scope: { entityType?: string; entityId?: string; floorId?: string; roomId?: string },
    heading: string,
  ): Promise<ReportSection> {
    const filters: Prisma.Sql[] = [Prisma.empty];
    if (scope.entityType) filters.push(Prisma.sql`AND t."entityType"::text = ${scope.entityType}`);
    if (scope.entityId) filters.push(Prisma.sql`AND t."entityId" = ${scope.entityId}`);
    if (scope.floorId) filters.push(Prisma.sql`AND f."id" = ${scope.floorId}`);
    if (scope.roomId) filters.push(Prisma.sql`AND rm."id" = ${scope.roomId}`);
    const rows = await this.prisma.$queryRaw<
      {
        floor: string | null;
        floor_no: number | null;
        room: string | null;
        room_name: string | null;
        kind: string;
        tag: string | null;
        name: string | null;
        parameter: string;
        unit: string | null;
        avg: number;
        min: number;
        max: number;
        latest: number;
        latest_at: Date;
        count: number;
      }[]
    >`
      SELECT f."name" AS floor, f."floorNumber" AS floor_no, rm."roomNumber" AS room, rm."name" AS room_name,
             t."entityType"::text AS kind, COALESCE(d."tag", e."tag") AS tag, COALESCE(d."name", e."name") AS name,
             p."name" AS parameter, p."unit",
             AVG(t."value")::float AS avg, MIN(t."value")::float AS min, MAX(t."value")::float AS max,
             (ARRAY_AGG(t."value" ORDER BY t."recordedAt" DESC))[1]::float AS latest,
             MAX(t."recordedAt") AS latest_at, COUNT(*)::int AS count
      FROM ${tableFor(kind)} t
      JOIN "Parameter" p ON p."id" = t."parameterId"
      LEFT JOIN "Device" d ON d."id" = t."deviceId"
      LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
      LEFT JOIN "Room" rm ON rm."id" = COALESCE(d."roomId", e."roomId")
      LEFT JOIN "Floor" f ON f."id" = rm."floorId"
      WHERE t."buildingId" = ${buildingId} AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
        ${Prisma.join(filters, ' ')}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9
      ORDER BY 2 NULLS LAST, 3 NULLS LAST, 6 NULLS LAST, 8
      LIMIT ${MAX_ROWS}`;
    return {
      key: `assets-${heading}`,
      heading,
      note: `${kind === 'LIVE' ? 'Live (measured)' : 'Baseline (energy model)'} readings in the period. Latest = last value before the end of the period.`,
      columns: ['Floor', 'Room', 'Type', 'Tag', 'Name', 'Parameter', 'Unit', 'Average', 'Minimum', 'Maximum', 'Latest', 'Latest at', 'Readings'],
      rows: rows.map((r) => [
        r.floor,
        r.room ? `${r.room}${r.room_name && r.room_name !== r.room ? ` – ${r.room_name}` : ''}` : null,
        r.kind === 'DEVICE' ? 'Device' : r.kind === 'EQUIPMENT' ? 'Equipment' : r.kind,
        r.tag,
        r.name,
        r.parameter,
        r.unit,
        r2(r.avg),
        r2(r.min),
        r2(r.max),
        r2(r.latest),
        r.latest_at ? hourText(new Date(r.latest_at)) : null,
        Number(r.count),
      ]),
    };
  }

  /** One item: a row per hour (up to 7 days) or per day, a column per parameter (average). */
  private async assetSeries(
    buildingId: string,
    kind: ReadingKind,
    from: Date,
    to: Date,
    days: number,
    entityId: string,
    tag: string,
  ): Promise<ReportSection> {
    const bucket = days <= 7 ? 'hour' : 'day';
    const rows = await this.prisma.$queryRaw<{ bucket: Date; name: string; unit: string | null; avg: number }[]>`
      SELECT date_trunc(${bucket}::text, t."recordedAt") AS bucket, p."name", p."unit", AVG(t."value")::float AS avg
      FROM ${tableFor(kind)} t JOIN "Parameter" p ON p."id" = t."parameterId"
      WHERE t."buildingId" = ${buildingId} AND t."entityId" = ${entityId}
        AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
      GROUP BY 1, 2, 3 ORDER BY 1, 2`;
    const params = [...new Map(rows.map((r) => [r.name, r.unit])).entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const byBucket = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const k = new Date(r.bucket).toISOString();
      if (!byBucket.has(k)) byBucket.set(k, new Map());
      byBucket.get(k)!.set(r.name, r.avg);
    }
    const fmt = bucket === 'hour' ? hourText : dateText;
    return {
      key: 'asset-series',
      heading: `${tag} – ${bucket === 'hour' ? 'hourly' : 'daily'} averages`,
      columns: [bucket === 'hour' ? 'Hour' : 'Date', ...params.map(([n, u]) => (u ? `${n} (${u})` : n))],
      rows: [...byBucket.entries()].map(([k, m]) => [fmt(new Date(k)), ...params.map(([n]) => r2(m.get(n)))]),
    };
  }
}
