import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { LatestValuesService } from '../readings/latest-values.service';
import { LINK_SOURCE_METERS_SQL } from '../readings/reading-tables';
import { PrismaService } from '../prisma/prisma.service';
import {
  CategoryRow,
  ensureBaseline,
  resolveCategory,
} from '../predicted-categories/category.util';
import { TenancyService, isSuperAdmin } from '../tenancy/tenancy.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PermissionsList as P } from '../auth/constants/permissions';
import {
  PredictedDeleteDto,
  PredictedUploadDto,
} from './dto/predicted-upload.dto';
import { canonicalParameterName } from '../common/utils/parameter-name.util';
import { canImport, PermissionsList as PL } from '../auth/constants/permissions';

/** Source written for uploaded predicted values (stored in the PredictedData table). */
const PREDICTED_SOURCE = 'DIGITAL_DELIVERY';
const BATCH = 5000;

type Db = any;
type Resolved = {
  index: number;
  entityInput: string | null;
  entity: {
    type: 'DEVICE' | 'EQUIPMENT' | 'SENSOR' | 'LIGHTING';
    id: string | null;
    tag: string;
    via: 'equipment' | 'device' | 'room' | 'new-meter' | 'sensor' | 'lighting';
    roomId?: string;
  } | null;
  parameter: {
    id: string | null;
    name: string;
    unit: string | null;
    isNew: boolean;
  };
  values: number;
  errors: string[];
};

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** "Lights Electricity (kW)" → { name: "Lights Electricity", unit: "kW" } */
export function splitNameAndUnit(raw: string, unit?: string) {
  const text = raw.trim();
  const match = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(text);
  if (match)
    return { name: match[1].trim(), unit: unit?.trim() || match[2].trim() };
  return { name: text, unit: unit?.trim() || null };
}

/** Common spelling differences between model exports and the parameter catalog. */
const PARAMETER_ALIASES: Record<string, string> = {
  equipelectricity: 'equipmentelectricity',
  lightselectricity: 'lightselectricity',
  lightingelectricity: 'lightselectricity',
};

/**
 * Predicted (Digital Delivery) time-series data.
 *
 * The browser reads the workbook and sends one sheet at a time in column form
 * (timestamps + one array of values per column), after the admin reviewed the
 * column mapping. preview() and upload() share the same resolution so what was
 * reviewed is what is written.
 */
@Injectable()
export class PredictedDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly authorization: AuthorizationService,
    private readonly latestValues: LatestValuesService,
  ) {}

  // ================================================================ status

  async status(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);

    const byType = await this.prisma.$queryRaw<
      { type: string; count: number; first: Date | null; last: Date | null; entities: number; parameters: number }[]
    >`
      SELECT t."entityType"::text AS type, COUNT(*)::int AS count, MIN(t."recordedAt") AS first, MAX(t."recordedAt") AS last,
             COUNT(DISTINCT t."entityId")::int AS entities, COUNT(DISTINCT t."parameterId")::int AS parameters
      FROM "PredictedData" t
      WHERE t."buildingId" = ${buildingId}
      GROUP BY 1`;
    const sumOf = (types: string[]) => {
      const rows = byType.filter((r) => types.includes(r.type));
      if (!rows.length) return { count: 0, first: null, last: null, entities: 0, parameters: 0 };
      const firsts = rows.map((r) => r.first).filter(Boolean) as Date[];
      const lasts = rows.map((r) => r.last).filter(Boolean) as Date[];
      return {
        count: rows.reduce((a, r) => a + r.count, 0),
        first: firsts.length ? new Date(Math.min(...firsts.map((d) => +d))) : null,
        last: lasts.length ? new Date(Math.max(...lasts.map((d) => +d))) : null,
        entities: rows.reduce((a, r) => a + r.entities, 0),
        parameters: Math.max(...rows.map((r) => r.parameters)),
      };
    };

    const [assets] = await this.prisma.$queryRaw<
      {
        count: number;
        first: Date | null;
        last: Date | null;
        entities: number;
        parameters: number;
      }[]
    >`
      SELECT COUNT(*)::int AS count, MIN(t."recordedAt") AS first, MAX(t."recordedAt") AS last,
             COUNT(DISTINCT t."entityId")::int AS entities,
             COUNT(DISTINCT t."parameterId")::int AS parameters
      FROM "PredictedData" t
      WHERE t."buildingId" = ${buildingId} AND t."entityType"::text IN ('DEVICE', 'EQUIPMENT')`;

    const energy = await this.prisma.$queryRaw<
      {
        scenario: string;
        count: number;
        first: Date | null;
        last: Date | null;
        enduses: number;
      }[]
    >`
      SELECT s."scenarioType" AS scenario, COUNT(r."id")::int AS count, MIN(r."recordedAt") AS first, MAX(r."recordedAt") AS last,
             COUNT(DISTINCT r."endUseId")::int AS enduses
      FROM "EnergyScenario" s LEFT JOIN "EnergyScenarioResult" r ON r."scenarioId" = s."id"
      WHERE s."buildingId" = ${buildingId}
      GROUP BY s."scenarioType"`;

    const [weather] = await this.prisma.$queryRaw<
      {
        count: number;
        first: Date | null;
        last: Date | null;
        parameters: number;
      }[]
    >`
      SELECT COUNT(w."id")::int AS count, MIN(w."recordedAt") AS first, MAX(w."recordedAt") AS last,
             COUNT(DISTINCT w."parameterId")::int AS parameters
      FROM "WeatherStation" s LEFT JOIN "WeatherReading" w ON w."weatherStationId" = s."id"
      WHERE s."buildingId" = ${buildingId}`;

    const datasets = await this.prisma.predictedDataset.findMany({
      where: { buildingId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });

    const categories = await this.prisma.$queryRaw<
      {
        id: string;
        name: string;
        code: string;
        description: string | null;
        isBaseline: boolean;
        energyScenarioType: string;
        assetValues: number;
        energyValues: number;
        first: Date | null;
        last: Date | null;
      }[]
    >`
      SELECT c."id", c."name", c."code", c."description", c."isBaseline", c."energyScenarioType",
             (CASE WHEN c."isBaseline" THEN (SELECT COUNT(*) FROM "PredictedData" d WHERE d."buildingId" = c."buildingId")
                   ELSE (SELECT COUNT(*) FROM "PredictedCategoryData" d WHERE d."categoryId" = c."id") END)::int AS "assetValues",
             (SELECT COUNT(r."id") FROM "EnergyScenario" s JOIN "EnergyScenarioResult" r ON r."scenarioId" = s."id"
               WHERE s."buildingId" = c."buildingId" AND (s."categoryId" = c."id"
                 OR (s."categoryId" IS NULL AND s."scenarioType" = c."energyScenarioType" AND c."energyScenarioType" <> 'CATEGORY')))::int AS "energyValues",
             NULL::timestamp AS first, NULL::timestamp AS last
      FROM "PredictedCategory" c
      WHERE c."buildingId" = ${buildingId}
      ORDER BY c."isBaseline" DESC, c."sortOrder", c."name"`;

    return {
      buildingId,
      assets,
      sensors: sumOf(['SENSOR']),
      lighting: sumOf(['LIGHTING']),
      energy: Object.fromEntries(energy.map((row) => [row.scenario, row])),
      weather,
      datasets,
      categories,
    };
  }

  // ======================================================== preview/upload

  private async assertCanImport(user: AuthenticatedUser) {
    if (isSuperAdmin(user)) return null;
    const permissions = await this.authorization.getPermissions(
      user.id,
      user.roleId,
    );
    if (!canImport(permissions, PL.CALIBRATED_DATA_CREATE, PL.CALIBRATED_DATA_UPDATE, PL.SMART_IMPORT_EXECUTE))
      throw new BadRequestException(
        'You do not have permission to import data.',
      );
    return permissions;
  }

  private parseTimestamps(timestamps: string[]) {
    const dates = timestamps.map((value) => new Date(value));
    const bad = dates.findIndex((date) => Number.isNaN(date.getTime()));
    if (bad >= 0)
      throw new BadRequestException(
        `Row ${bad + 1} has an invalid timestamp: "${timestamps[bad]}".`,
      );
    const seen = new Set<number>();
    const duplicates: number[] = [];
    dates.forEach((date, index) => {
      if (seen.has(date.getTime())) duplicates.push(index + 1);
      seen.add(date.getTime());
    });
    // A loop, not Math.min(...times): spreading 100k+ values overflows the call stack.
    let min = Infinity;
    let max = -Infinity;
    for (const date of dates) {
      const t = date.getTime();
      if (t < min) min = t;
      if (t > max) max = t;
    }
    return { dates, from: new Date(min), to: new Date(max), duplicates };
  }

  /** Shared by preview and upload. */
  private async resolve(
    db: Db,
    user: AuthenticatedUser,
    dto: PredictedUploadDto,
    permissions: Set<string> | null,
  ) {
    const building = await this.tenancy.assertBuilding(user, dto.buildingId);
    const createParameters = dto.createMissingParameters !== false;
    const createMeters = dto.createMissingMeters !== false;
    const canCreateCatalog =
      !permissions || permissions.has(P.PARAMETERS_CREATE);
    const canCreateDevices = !permissions || permissions.has(P.DEVICES_CREATE);

    for (const [i, column] of dto.columns.entries()) {
      if (column.values.length === 0 && column.count !== undefined) continue; // preview of a big file
      if (column.values.length !== dto.timestamps.length) {
        throw new BadRequestException(
          `Column ${i + 1} (${column.parameter}) has ${column.values.length} values for ${dto.timestamps.length} timestamps.`,
        );
      }
    }

    // --- catalogs ------------------------------------------------------
    const catalog =
      dto.kind === 'ENERGY'
        ? await db.energyEndUse.findMany({
            select: { id: true, name: true, unit: true },
          })
        : await db.parameter.findMany({
            select: { id: true, name: true, unit: true },
          });
    const byName = new Map<
      string,
      { id: string; name: string; unit: string | null }
    >();
    for (const item of catalog) byName.set(squash(item.name), item);

    // --- entities in this building (ASSET) ----------------------------
    const inBuilding = { room: { floor: { buildingId: dto.buildingId } } };
    const rawTarget = dto.kind === 'ASSET' ? (dto.target ?? 'ASSET') : null;
    const target = rawTarget === 'OTHER_EQUIPMENT' ? 'ASSET' : rawTarget;
    const [equipment, devices, rooms, sensors, lights] =
      dto.kind === 'ASSET'
        ? await Promise.all([
            db.equipment.findMany({
              where: inBuilding,
              select: { id: true, tag: true, name: true, roomId: true },
            }),
            db.device.findMany({
              where: inBuilding,
              select: {
                id: true,
                tag: true,
                name: true,
                roomId: true,
                deviceType: { select: { name: true } },
              },
            }),
            db.room.findMany({
              where: { floor: { buildingId: dto.buildingId } },
              select: { id: true, roomNumber: true, name: true },
            }),
            db.sensor.findMany({
              where: inBuilding,
              select: { id: true, tag: true, name: true, type: true, roomId: true },
            }),
            // Lighting installations with their own tag (raw: column added in 20261228200000).
            db.$queryRaw`
              SELECT li."id", li."tag", li."name", l."tag" AS "lightingTag", r."roomNumber"
              FROM "LightingInstallation" li
              JOIN "Lighting" l ON l."id" = li."lightingId"
              JOIN "Room" r ON r."id" = li."roomId" JOIN "Floor" f ON f."id" = r."floorId"
              WHERE f."buildingId" = ${dto.buildingId}`,
          ])
        : [[], [], [], [], []];
    const sensorByTag = new Map<string, any>(
      sensors.map((x: any) => [squash(x.tag), x]),
    );
    // Lighting by its own tag, and by "<fitting tag>@<room>" (only when unique).
    const lightByTag = new Map<string, any>();
    const lightByPair = new Map<string, any[]>();
    for (const l of lights as any[]) {
      // Installations without their own tag answer to "<type tag>-<room number>".
      if (!l.tag) l.tag = `${l.lightingTag}-${l.roomNumber}`;
      lightByTag.set(squash(l.tag), l);
      const pair = `${squash(l.lightingTag)}@${squash(l.roomNumber)}`;
      lightByPair.set(pair, [...(lightByPair.get(pair) ?? []), l]);
    }
    // Other equipment (category OTHER) is uploaded on its own: OTHER_EQUIPMENT
    // takes only those tags, ASSET takes everything else.
    const otherIds = dto.kind === 'ASSET' ? await this.otherEquipmentIds(db, dto.buildingId) : new Set<string>();
    const otherOnly = rawTarget === 'OTHER_EQUIPMENT';
    const equipmentByTag = new Map<string, any>(
      equipment.filter((e: any) => (otherOnly ? otherIds.has(e.id) : true)).map((e: any) => [squash(e.tag), e]),
    );
    const hvacTags = new Set<string>(equipment.filter((e: any) => !otherIds.has(e.id)).map((e: any) => squash(e.tag)));
    const deviceByTag = new Map<string, any>(
      devices.map((d: any) => [squash(d.tag), d]),
    );
    const roomByNumber = new Map<string, any>(
      rooms.map((r: any) => [squash(r.roomNumber), r]),
    );

    // Row 1 may hold names instead of tags: the item's name finds it too (when unique).
    const byNameOnce = (list: any[]) => {
      const m = new Map<string, any>();
      const dup = new Set<string>();
      for (const x of list) {
        const k = x.name ? squash(x.name) : '';
        if (!k) continue;
        if (m.has(k)) dup.add(k);
        m.set(k, x);
      }
      dup.forEach((k) => m.delete(k));
      return m;
    };
    const equipmentByName = byNameOnce(equipment.filter((e: any) => equipmentByTag.has(squash(e.tag))));
    const deviceByName = byNameOnce(devices);
    const sensorByName = byNameOnce(sensors);
    const lightByName = byNameOnce(lights as any[]);
    const roomByName = byNameOnce(rooms);

    const resolved: Resolved[] = dto.columns.map((column, index) => {
      const errors: string[] = [];
      const split = splitNameAndUnit(column.parameter, column.unit);
      const name = dto.kind === 'ENERGY' ? split.name : canonicalParameterName(split.name);
      const unit = split.unit;
      if (!name) errors.push('Parameter name is empty.');
      const key = squash(name);
      const found = byName.get(key) ?? byName.get(PARAMETER_ALIASES[key] ?? '');
      if (!found && !createParameters)
        errors.push(
          `Unknown ${dto.kind === 'ENERGY' ? 'end use' : 'parameter'} "${name}".`,
        );
      if (!found && createParameters && !canCreateCatalog)
        errors.push(
          `"${name}" does not exist and you cannot create parameters.`,
        );

      let entity: Resolved['entity'] = null;
      const token = column.entity?.trim() || null;
      if (dto.kind === 'ASSET') {
        if (!token) {
          errors.push(
            'Choose the equipment, device or room this column belongs to.',
          );
        } else {
          const t = squash(token);
          const sensor = target === 'SENSOR' ? sensorByTag.get(t) ?? sensorByName.get(t) ?? null : null;
          let light: any = null;
          if (target === 'LIGHTING') {
            light = lightByTag.get(t) ?? lightByName.get(t) ?? null;
            if (!light && token.includes('@')) {
              const [fit, roomNo] = token.split('@').map((x) => squash(x));
              const list = lightByPair.get(`${fit}@${roomNo}`) ?? [];
              if (list.length === 1) light = list[0];
              else if (list.length > 1)
                errors.push(
                  `"${token}" matches ${list.length} lighting installations. Use their own tags (${list.map((l) => l.tag).join(', ')}).`,
                );
            }
          }
          const eq = target === 'ASSET' ? equipmentByTag.get(t) ?? (deviceByTag.has(t) ? null : equipmentByName.get(t)) ?? null : null;
          const dev = target === 'ASSET' && !otherOnly ? deviceByTag.get(t) ?? (eq ? null : deviceByName.get(t)) ?? null : null;
          const room = target === 'ASSET' && !otherOnly ? roomByNumber.get(t) ?? roomByName.get(t) ?? null : null;
          if (otherOnly && !eq && (hvacTags.has(t) || deviceByTag.has(t)))
            errors.push(`"${token}" is HVAC equipment or a device, not Other equipment. Upload it as "HVAC equipment / device data".`);
          if (target === 'SENSOR' && !sensor && (deviceByTag.has(t) || equipmentByTag.has(t)))
            errors.push(
              `"${token}" is a device / equipment, not a sensor. Upload it as "Equipment / device data".`,
            );
          if (sensor) {
            entity = { type: 'SENSOR', id: sensor.id, tag: sensor.tag, via: 'sensor' };
          } else if (light) {
            entity = { type: 'LIGHTING', id: light.id, tag: light.tag ?? token, via: 'lighting' };
          } else if (eq)
            entity = {
              type: 'EQUIPMENT',
              id: eq.id,
              tag: eq.tag,
              via: 'equipment',
            };
          else if (dev)
            entity = {
              type: 'DEVICE',
              id: dev.id,
              tag: dev.tag,
              via: 'device',
            };
          else if (room) {
            const inRoom = devices.filter((d: any) => d.roomId === room.id);
            const meter =
              inRoom.find(
                (d: any) => squash(d.tag) === squash(`EM-${room.roomNumber}`),
              ) ??
              (inRoom.length === 1
                ? inRoom[0]
                : inRoom.find((d: any) =>
                    /meter/i.test(d.deviceType?.name ?? ''),
                  ));
            if (meter)
              entity = {
                type: 'DEVICE',
                id: meter.id,
                tag: meter.tag,
                via: 'room',
                roomId: room.id,
              };
            else if (createMeters && canCreateDevices)
              entity = {
                type: 'DEVICE',
                id: null,
                tag: `EM-${room.roomNumber}`,
                via: 'new-meter',
                roomId: room.id,
              };
            else
              errors.push(
                `Room ${room.roomNumber} has no meter device to attach this data to.`,
              );
          } else {
            errors.push(
              target === 'SENSOR'
                ? `"${token}" is not a sensor tag in this building. Add the sensor first (Sensors page or Bulk Import → Sensors).`
                : target === 'LIGHTING'
                  ? `"${token}" is not a lighting tag (or "<fitting tag>@<room>") in this building.`
                  : `"${token}" is not an equipment tag, device tag or room number in this building. Sensors and lighting have their own upload kinds.`,
            );
          }
        }
      }

      return {
        index,
        entityInput: token,
        entity,
        parameter: {
          id: found?.id ?? null,
          name: found?.name ?? name,
          unit: unit ?? found?.unit ?? null,
          isNew: !found,
        },
        values:
          column.values.length === 0 && column.count !== undefined
            ? column.count
            : column.values.filter(
                (v) =>
                  v !== null && v !== undefined && Number.isFinite(Number(v)),
              ).length,
        errors,
      };
    });

    // Two columns writing the same entity + parameter would collide.
    const seen = new Map<string, number>();
    for (const column of resolved) {
      const key = `${column.entity?.tag ?? ''}|${squash(column.parameter.name)}`;
      if (seen.has(key))
        column.errors.push(
          `Same item and parameter as column ${seen.get(key)! + 1}.`,
        );
      else seen.set(key, column.index);
    }

    return { building, resolved };
  }

  /** Energy scenario holding a category's end-use results (older rows: matched by scenarioType). */
  private async findScenario(
    db: Db,
    buildingId: string,
    category: CategoryRow,
  ) {
    return (
      (await db.energyScenario.findFirst({
        where: { buildingId, categoryId: category.id },
      })) ??
      (category.energyScenarioType !== 'CATEGORY'
        ? await db.energyScenario.findFirst({
            where: {
              buildingId,
              scenarioType: category.energyScenarioType,
              categoryId: null,
            },
          })
        : null)
    );
  }

  /** Prisma model that stores a category's device / equipment values. */
  private assetModel(category: CategoryRow | null) {
    return !category || category.isBaseline
      ? 'predictedData'
      : 'predictedCategoryData';
  }

  private async existingCount(
    db: Db,
    dto: PredictedUploadDto,
    resolved: Resolved[],
    from: Date,
    to: Date,
    category: CategoryRow | null,
  ) {
    if (dto.kind === 'ASSET') {
      const pairs = resolved.filter((c) => c.entity?.id && c.parameter.id);
      if (!pairs.length) return 0;
      if (dto.kind === 'ASSET' && dto.categoryName && !category) return 0;
      return db[this.assetModel(category)].count({
        where: {
          ...(category && !category.isBaseline
            ? { categoryId: category.id }
            : {}),
          recordedAt: { gte: from, lte: to },
          OR: pairs.map((c) => ({
            parameterId: c.parameter.id,
            entityId: c.entity!.id,
          })),
        },
      });
    }
    if (dto.kind === 'ENERGY') {
      if (!category) return 0;
      const scenario = await this.findScenario(db, dto.buildingId, category);
      const ids = resolved.map((c) => c.parameter.id).filter(Boolean);
      if (!scenario || !ids.length) return 0;
      return db.energyScenarioResult.count({
        where: {
          scenarioId: scenario.id,
          endUseId: { in: ids },
          recordedAt: { gte: from, lte: to },
        },
      });
    }
    const station = await db.weatherStation.findFirst({
      where: { buildingId: dto.buildingId },
    });
    const ids = resolved.map((c) => c.parameter.id).filter(Boolean);
    if (!station || !ids.length) return 0;
    return db.weatherReading.count({
      where: {
        weatherStationId: station.id,
        parameterId: { in: ids },
        recordedAt: { gte: from, lte: to },
      },
    });
  }

  async preview(user: AuthenticatedUser, dto: PredictedUploadDto) {
    const permissions = await this.assertCanImport(user);
    const { dates, from, to, duplicates } = this.parseTimestamps(
      dto.timestamps,
    );
    const { resolved } = await this.resolve(
      this.prisma,
      user,
      dto,
      permissions,
    );
    const cat =
      dto.kind === 'WEATHER'
        ? { category: null, isNew: false, name: '' }
        : await resolveCategory(this.prisma, dto.buildingId, dto, false);
    const existing = await this.existingCount(
      this.prisma,
      dto,
      resolved,
      from,
      to,
      cat.category,
    );
    const errors =
      resolved.reduce((sum, c) => sum + c.errors.length, 0) +
      (duplicates.length ? 1 : 0);

    return {
      valid: errors === 0 && !(dto.mode === 'NEW' && existing > 0),
      errorCount: errors,
      timestampCount: dates.length,
      duplicateTimestamps: duplicates.slice(0, 20),
      from,
      to,
      existing,
      modeWarning:
        dto.mode === 'NEW' && existing > 0
          ? `${existing} predicted values already exist for these items in this period. Choose "Update existing" or "Replace all".`
          : null,
      valueCount: resolved.reduce((sum, c) => sum + c.values, 0),
      columns: resolved,
      category:
        dto.kind === 'WEATHER'
          ? null
          : {
              id: cat.category?.id ?? null,
              name: cat.name,
              isNew: cat.isNew,
              isBaseline: Boolean(cat.category?.isBaseline),
              description: cat.category?.description ?? null,
            },
    };
  }

  async upload(user: AuthenticatedUser, dto: PredictedUploadDto) {
    const result = await this.uploadInTransaction(user, dto);
    if (dto.kind === 'ASSET' && dto.finalize !== false)
      await this.afterAssetDataChange(dto.buildingId);
    return result;
  }

  /** Register uploaded item/parameter pairs as asset parameters and refresh latest predicted values. */
  private async afterAssetDataChange(buildingId: string) {
    await this.latestValues.rebuild(buildingId, 'PREDICTED');
    await this.prisma.$executeRaw`
      INSERT INTO "AssetParameter" ("id", "entityType", "deviceId", "equipmentId", "sensorId", "lightingInstallationId", "parameterId", "isEnergyMeter", "updatedAt")
      SELECT 'ap_' || md5(tl."entityId" || tl."parameterId"),
             tl."entityType", tl."deviceId", tl."equipmentId",
             CASE WHEN tl."entityType"::text = 'SENSOR' THEN tl."entityId" END,
             CASE WHEN tl."entityType"::text = 'LIGHTING' THEN tl."entityId" END,
             tl."parameterId",
             (tl."entityType"::text IN ('DEVICE', 'EQUIPMENT') AND p."unit" ILIKE 'kw' AND p."name" ~* '(electric|power)'), NOW()
      FROM "LatestValue" tl
      JOIN "Parameter" p ON p."id" = tl."parameterId"
      WHERE tl."buildingId" = ${buildingId}
      ON CONFLICT DO NOTHING`;
    // Items / parameters that so far only have ECM (non-Baseline) values.
    await this.prisma.$executeRaw`
      INSERT INTO "AssetParameter" ("id", "entityType", "deviceId", "equipmentId", "sensorId", "lightingInstallationId", "parameterId", "isEnergyMeter", "updatedAt")
      SELECT 'ap_' || md5(d."entityId" || d."parameterId"),
             d."entityType", d."deviceId", d."equipmentId",
             CASE WHEN d."entityType"::text = 'SENSOR' THEN d."entityId" END,
             CASE WHEN d."entityType"::text = 'LIGHTING' THEN d."entityId" END,
             d."parameterId",
             (d."entityType"::text IN ('DEVICE', 'EQUIPMENT') AND p."unit" ILIKE 'kw' AND p."name" ~* '(electric|power)'), NOW()
      FROM (SELECT DISTINCT "entityType", "entityId", "deviceId", "equipmentId", "parameterId"
            FROM "PredictedCategoryData" WHERE "buildingId" = ${buildingId}) d
      JOIN "Parameter" p ON p."id" = d."parameterId"
      ON CONFLICT DO NOTHING`;
    await this.prisma.$executeRaw(LINK_SOURCE_METERS_SQL(buildingId));
  }

  private async uploadInTransaction(
    user: AuthenticatedUser,
    dto: PredictedUploadDto,
  ) {
    const permissions = await this.assertCanImport(user);
    const { dates, from, to, duplicates } = this.parseTimestamps(
      dto.timestamps,
    );
    if (duplicates.length)
      throw new BadRequestException(
        `Duplicate timestamps on rows ${duplicates.slice(0, 10).join(', ')}.`,
      );

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(772019)) l`;
        const db = tx as Db;
        const { building, resolved } = await this.resolve(
          db,
          user,
          dto,
          permissions,
        );
        const errors = resolved.flatMap((c) =>
          c.errors.map((e) => `Column ${c.index + 1}: ${e}`),
        );
        if (errors.length)
          throw new BadRequestException({
            message: 'Fix the column mapping first.',
            errors: errors.slice(0, 50),
          });

        const category =
          dto.kind === 'WEATHER'
            ? null
            : (await resolveCategory(db, dto.buildingId, dto, true)).category;
        const existing = await this.existingCount(
          db,
          dto,
          resolved,
          from,
          to,
          category,
        );
        if (dto.mode === 'NEW' && existing > 0) {
          throw new ConflictException(
            `${existing} predicted values already exist for these items in this period. Use "Update existing" or "Replace all".`,
          );
        }

        // ---- create missing catalog entries / meters ----------------------
        const seq = new Map<string, number>();
        const next = async (model: string) => {
          if (!seq.has(model)) {
            const last = await db[model].findFirst({
              orderBy: { seqNo: 'desc' },
              select: { seqNo: true },
            });
            seq.set(model, last?.seqNo ?? 0);
          }
          const value = seq.get(model)! + 1;
          seq.set(model, value);
          return value;
        };

        const created = { parameters: 0, endUses: 0, meters: 0 };
        const createdByName = new Map<string, string>();
        for (const column of resolved) {
          if (column.parameter.id) continue;
          const key = squash(column.parameter.name);
          if (createdByName.has(key)) {
            column.parameter.id = createdByName.get(key)!;
            continue;
          }
          const record =
            dto.kind === 'ENERGY'
              ? await db.energyEndUse.create({
                  data: {
                    seqNo: await next('energyEndUse'),
                    name: column.parameter.name,
                    unit: column.parameter.unit ?? 'kW',
                    description: 'Created by predicted-data import',
                  },
                })
              : await db.parameter.create({
                  data: {
                    seqNo: await next('parameter'),
                    name: column.parameter.name,
                    unit: column.parameter.unit,
                    description: 'Created by predicted-data import',
                  },
                });
          dto.kind === 'ENERGY' ? created.endUses++ : created.parameters++;
          column.parameter.id = record.id;
          createdByName.set(key, record.id);
        }

        if (dto.kind === 'ASSET') {
          const needMeter = resolved.filter(
            (c) => c.entity?.via === 'new-meter',
          );
          if (needMeter.length) {
            let meterType = await db.deviceType.findFirst({
              where: { name: { equals: 'Energy Meter', mode: 'insensitive' } },
            });
            if (!meterType)
              meterType = await db.deviceType.create({
                data: {
                  seqNo: await next('deviceType'),
                  name: 'Energy Meter',
                  description: 'Room energy meter',
                },
              });
            const byRoom = new Map<string, string>();
            for (const column of needMeter) {
              const roomId = column.entity!.roomId!;
              if (!byRoom.has(roomId)) {
                const device = await db.device.create({
                  data: {
                    seqNo: await next('device'),
                    tag: column.entity!.tag,
                    name: `Room energy meter ${column.entity!.tag.replace(/^EM-/, '')}`,
                    deviceTypeId: meterType.id,
                    roomId,
                  },
                });
                byRoom.set(roomId, device.id);
                created.meters++;
              }
              column.entity!.id = byRoom.get(roomId)!;
            }
          }
        }

        // ---- delete according to mode ------------------------------------
        let deleted = 0;
        if (dto.mode === 'REPLACE')
          deleted = await this.deleteAll(
            db,
            dto.buildingId,
            dto.kind,
            category,
            dto.target,
          );
        else if (dto.mode === 'UPDATE')
          deleted = await this.deleteOverlap(
            db,
            dto,
            resolved,
            from,
            to,
            category,
          );

        // ---- insert -------------------------------------------------------
        let inserted = 0;
        const write = async (
          model: string,
          rows: Record<string, unknown>[],
        ) => {
          for (let i = 0; i < rows.length; i += BATCH) {
            const chunk = rows.slice(i, i + BATCH);
            // PredictedData numbers itself (BIGINT identity); other tables still use seqNo counters.
            if (
              model !== 'predictedData' &&
              model !== 'predictedCategoryData'
            ) {
              const start = await next(model);
              seq.set(model, start - 1 + chunk.length);
              chunk.forEach((row, k) => (row.seqNo = start + k));
            }
            const result = await db[model].createMany({
              data: chunk,
              skipDuplicates: true,
            });
            inserted += result.count;
          }
        };

        if (dto.kind === 'ASSET') {
          const rows: Record<string, unknown>[] = [];
          for (const column of resolved) {
            const values = dto.columns[column.index].values;
            values.forEach((value, i) => {
              if (
                value === null ||
                value === undefined ||
                !Number.isFinite(Number(value))
              )
                return;
              rows.push({
                buildingId: dto.buildingId,
                entityType: column.entity!.type,
                entityId: column.entity!.id,
                deviceId:
                  column.entity!.type === 'DEVICE' ? column.entity!.id : null,
                equipmentId:
                  column.entity!.type === 'EQUIPMENT'
                    ? column.entity!.id
                    : null,
                parameterId: column.parameter.id,
                recordedAt: dates[i],
                value: Number(value),
                source: PREDICTED_SOURCE,
                ...(category && !category.isBaseline
                  ? { categoryId: category.id }
                  : {}),
              });
            });
            if (rows.length >= BATCH * 4)
              await write(this.assetModel(category), rows.splice(0));
          }
          await write(this.assetModel(category), rows);
        } else if (dto.kind === 'ENERGY') {
          const cat = category!;
          let scenario = await this.findScenario(db, dto.buildingId, cat);
          if (!scenario) {
            let name = `${cat.name} model`;
            if (
              await db.energyScenario.findFirst({
                where: { buildingId: dto.buildingId, name },
              })
            )
              name = `${cat.name} model (${cat.code})`;
            scenario = await db.energyScenario.create({
              data: {
                seqNo: await next('energyScenario'),
                name,
                scenarioType: cat.energyScenarioType,
                categoryId: cat.id,
                description: 'Created by predicted-data import',
                organizationId: building.organizationId,
                buildingId: dto.buildingId,
                startDate: from,
                endDate: to,
              },
            });
          } else {
            await db.energyScenario.update({
              where: { id: scenario.id },
              data: {
                isActive: true,
                categoryId: cat.id,
                startDate:
                  dto.mode === 'REPLACE' || from < scenario.startDate
                    ? from
                    : scenario.startDate,
                endDate:
                  dto.mode === 'REPLACE' || to > scenario.endDate
                    ? to
                    : scenario.endDate,
              },
            });
          }
          const rows: Record<string, unknown>[] = [];
          for (const column of resolved) {
            dto.columns[column.index].values.forEach((value, i) => {
              if (
                value === null ||
                value === undefined ||
                !Number.isFinite(Number(value))
              )
                return;
              rows.push({
                scenarioId: scenario.id,
                endUseId: column.parameter.id,
                recordedAt: dates[i],
                periodType: 'HOURLY',
                value: Number(value),
                unit: column.parameter.unit ?? 'kW',
                source: PREDICTED_SOURCE,
              });
            });
            if (rows.length >= BATCH * 4)
              await write('energyScenarioResult', rows.splice(0));
          }
          await write('energyScenarioResult', rows);
        } else {
          let station = await db.weatherStation.findFirst({
            where: { buildingId: dto.buildingId },
          });
          if (!station) {
            station = await db.weatherStation.create({
              data: {
                seqNo: await next('weatherStation'),
                name: `Weather · ${building.id}`,
                sourceName: dto.fileName ?? 'Imported weather file',
                sourceFile: dto.fileName,
                organizationId: building.organizationId,
                buildingId: dto.buildingId,
              },
            });
          }
          const rows: Record<string, unknown>[] = [];
          for (const column of resolved) {
            dto.columns[column.index].values.forEach((value, i) => {
              if (
                value === null ||
                value === undefined ||
                !Number.isFinite(Number(value))
              )
                return;
              rows.push({
                weatherStationId: station.id,
                parameterId: column.parameter.id,
                recordedAt: dates[i],
                value: Number(value),
                source: 'IMPORT',
              });
            });
            if (rows.length >= BATCH * 4)
              await write('weatherReading', rows.splice(0));
          }
          await write('weatherReading', rows);
        }

        const dataset = await db.predictedDataset.create({
          data: {
            organizationId: building.organizationId,
            buildingId: dto.buildingId,
            kind: dto.kind,
            scenarioType:
              category?.energyScenarioType ?? dto.scenarioType ?? null,
            categoryId: category?.id ?? null,
            mode: dto.mode,
            fileName: dto.fileName ?? null,
            sheetName: dto.sheetName ?? null,
            columnCount: dto.columns.length,
            timestampCount: dates.length,
            valueCount: inserted,
            deletedCount: deleted,
            fromAt: from,
            toAt: to,
            summary: {
              created,
              columns: resolved.map((c) => ({
                entity: c.entity?.tag ?? null,
                parameter: c.parameter.name,
                values: c.values,
              })),
            },
            createdById: user.id,
          },
        });

        return {
          dataset,
          inserted,
          deleted,
          created,
          category: category
            ? {
                id: category.id,
                name: category.name,
                isBaseline: category.isBaseline,
              }
            : null,
        };
      },
      { timeout: 600_000, maxWait: 30_000 },
    );
  }

  // ================================================================ delete

  private async deleteOverlap(
    db: Db,
    dto: PredictedUploadDto,
    resolved: Resolved[],
    from: Date,
    to: Date,
    category: CategoryRow | null,
  ) {
    if (dto.kind === 'ASSET') {
      let count = 0;
      for (const column of resolved) {
        const result = await db[this.assetModel(category)].deleteMany({
          where: {
            ...(category && !category.isBaseline
              ? { categoryId: category.id }
              : {}),
            entityId: column.entity!.id,
            parameterId: column.parameter.id,
            recordedAt: { gte: from, lte: to },
          },
        });
        count += result.count;
      }
      return count;
    }
    if (dto.kind === 'ENERGY') {
      if (!category) return 0;
      const scenario = await this.findScenario(db, dto.buildingId, category);
      if (!scenario) return 0;
      const result = await db.energyScenarioResult.deleteMany({
        where: {
          scenarioId: scenario.id,
          endUseId: { in: resolved.map((c) => c.parameter.id) },
          recordedAt: { gte: from, lte: to },
        },
      });
      return result.count;
    }
    const station = await db.weatherStation.findFirst({
      where: { buildingId: dto.buildingId },
    });
    if (!station) return 0;
    const result = await db.weatherReading.deleteMany({
      where: {
        weatherStationId: station.id,
        parameterId: { in: resolved.map((c) => c.parameter.id) },
        recordedAt: { gte: from, lte: to },
      },
    });
    return result.count;
  }

  /** Ids of the building's Other equipment (category OTHER). */
  private async otherEquipmentIds(db: Db, buildingId: string) {
    const rows = await (db as any).$queryRaw`
      SELECT e."id" FROM "Equipment" e
      JOIN "Room" r ON r."id" = e."roomId" JOIN "Floor" f ON f."id" = r."floorId"
      WHERE f."buildingId" = ${buildingId} AND e."category" = 'OTHER'` as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  /** Removes every predicted value of a kind (and category) for the building. */
  private async deleteAll(
    db: Db,
    buildingId: string,
    kind: string,
    category: CategoryRow | null,
    target: string = 'ASSET',
  ) {
    if (kind === 'ASSET') {
      // Equipment / device data, sensor data and lighting data are replaced separately.
      const entityType = {
        in:
          target === 'SENSOR'
            ? ['SENSOR']
            : target === 'LIGHTING'
              ? ['LIGHTING']
              : target === 'OTHER_EQUIPMENT'
                ? ['EQUIPMENT']
                : ['DEVICE', 'EQUIPMENT'],
      };
      // HVAC and Other equipment are replaced separately.
      const other = target === 'ASSET' || target === 'OTHER_EQUIPMENT' ? [...(await this.otherEquipmentIds(db, buildingId))] : [];
      const scope: any =
        target === 'OTHER_EQUIPMENT'
          ? { equipmentId: { in: other } }
          : target === 'ASSET' && other.length
            ? { OR: [{ equipmentId: null }, { equipmentId: { notIn: other } }] }
            : {};
      const result =
        !category || category.isBaseline
          ? await db.predictedData.deleteMany({ where: { buildingId, entityType, ...scope } as any })
          : await db.predictedCategoryData.deleteMany({
              where: { buildingId, categoryId: category.id, entityType, ...scope } as any,
            });
      return result.count;
    }
    if (kind === 'ENERGY') {
      if (!category) return 0;
      const scenario = await this.findScenario(db, buildingId, category);
      if (!scenario) return 0;
      const result = await db.energyScenarioResult.deleteMany({
        where: { scenarioId: scenario.id },
      });
      return result.count;
    }
    const result = await db.weatherReading.deleteMany({
      where: { weatherStation: { buildingId } },
    });
    return result.count;
  }

  async remove(user: AuthenticatedUser, dto: PredictedDeleteDto) {
    const result = await this.removeInTransaction(user, dto);
    if (dto.kind === 'ASSET')
      await this.latestValues.rebuild(dto.buildingId, 'PREDICTED');
    return result;
  }

  private async removeInTransaction(
    user: AuthenticatedUser,
    dto: PredictedDeleteDto,
  ) {
    await this.assertCanImport(user);
    const building = await this.tenancy.assertBuilding(user, dto.buildingId);
    return this.prisma.$transaction(
      async (tx) => {
        const category =
          dto.kind === 'WEATHER'
            ? null
            : dto.categoryId
              ? (
                  await resolveCategory(
                    tx,
                    dto.buildingId,
                    { categoryId: dto.categoryId },
                    false,
                  )
                ).category
              : dto.scenarioType === 'BASELINE'
                ? await (tx as Db).predictedCategory.findFirst({
                    where: {
                      buildingId: dto.buildingId,
                      energyScenarioType: 'BASELINE',
                    },
                  })
                : await ensureBaseline(tx, dto.buildingId);
        const deleted = await this.deleteAll(
          tx,
          dto.buildingId,
          dto.kind,
          category,
          dto.target,
        );
        await (tx as Db).predictedDataset.create({
          data: {
            organizationId: building.organizationId,
            buildingId: dto.buildingId,
            kind: dto.kind,
            scenarioType:
              category?.energyScenarioType ?? dto.scenarioType ?? null,
            categoryId: category?.id ?? null,
            mode: 'DELETE',
            deletedCount: deleted,
            createdById: user.id,
          },
        });
        return { deleted };
      },
      { timeout: 300_000 },
    );
  }
}
