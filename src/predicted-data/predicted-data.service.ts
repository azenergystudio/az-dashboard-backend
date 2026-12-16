import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { LatestValuesService } from '../readings/latest-values.service';
import { LINK_SOURCE_METERS_SQL } from '../readings/reading-tables';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService, isSuperAdmin } from '../tenancy/tenancy.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PermissionsList as P } from '../auth/constants/permissions';
import {
  PredictedDeleteDto,
  PredictedUploadDto,
} from './dto/predicted-upload.dto';

/** Source written for uploaded predicted values (stored in the PredictedData table). */
const PREDICTED_SOURCE = 'DIGITAL_DELIVERY';
const BATCH = 5000;

type Db = any;
type Resolved = {
  index: number;
  entityInput: string | null;
  entity: {
    type: 'DEVICE' | 'EQUIPMENT';
    id: string | null;
    tag: string;
    via: 'equipment' | 'device' | 'room' | 'new-meter';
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
      WHERE t."buildingId" = ${buildingId}`;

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

    return {
      buildingId,
      assets,
      energy: Object.fromEntries(energy.map((row) => [row.scenario, row])),
      weather,
      datasets,
    };
  }

  // ======================================================== preview/upload

  private async assertCanImport(user: AuthenticatedUser) {
    if (isSuperAdmin(user)) return null;
    const permissions = await this.authorization.getPermissions(
      user.id,
      user.roleId,
    );
    if (!permissions.has(P.IMPORTS_EXECUTE))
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
    const [equipment, devices, rooms] =
      dto.kind === 'ASSET'
        ? await Promise.all([
            db.equipment.findMany({
              where: inBuilding,
              select: { id: true, tag: true, roomId: true },
            }),
            db.device.findMany({
              where: inBuilding,
              select: {
                id: true,
                tag: true,
                roomId: true,
                deviceType: { select: { name: true } },
              },
            }),
            db.room.findMany({
              where: { floor: { buildingId: dto.buildingId } },
              select: { id: true, roomNumber: true, name: true },
            }),
          ])
        : [[], [], []];
    const equipmentByTag = new Map<string, any>(
      equipment.map((e: any) => [squash(e.tag), e]),
    );
    const deviceByTag = new Map<string, any>(
      devices.map((d: any) => [squash(d.tag), d]),
    );
    const roomByNumber = new Map<string, any>(
      rooms.map((r: any) => [squash(r.roomNumber), r]),
    );

    const resolved: Resolved[] = dto.columns.map((column, index) => {
      const errors: string[] = [];
      const { name, unit } = splitNameAndUnit(column.parameter, column.unit);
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
          const eq = equipmentByTag.get(t);
          const dev = deviceByTag.get(t);
          const room = roomByNumber.get(t);
          if (eq)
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
              `"${token}" is not an equipment tag, device tag or room number in this building.`,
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

  private async existingCount(
    db: Db,
    dto: PredictedUploadDto,
    resolved: Resolved[],
    from: Date,
    to: Date,
  ) {
    if (dto.kind === 'ASSET') {
      const pairs = resolved.filter((c) => c.entity?.id && c.parameter.id);
      if (!pairs.length) return 0;
      return db.predictedData.count({
        where: {
          recordedAt: { gte: from, lte: to },
          OR: pairs.map((c) => ({
            parameterId: c.parameter.id,
            entityId: c.entity!.id,
          })),
        },
      });
    }
    if (dto.kind === 'ENERGY') {
      const scenario = await db.energyScenario.findFirst({
        where: { buildingId: dto.buildingId, scenarioType: dto.scenarioType },
      });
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
    if (dto.kind === 'ENERGY' && !dto.scenarioType)
      throw new BadRequestException(
        'Choose Baseline or Proposed for energy data.',
      );
    const { dates, from, to, duplicates } = this.parseTimestamps(
      dto.timestamps,
    );
    const { resolved } = await this.resolve(
      this.prisma,
      user,
      dto,
      permissions,
    );
    const existing = await this.existingCount(
      this.prisma,
      dto,
      resolved,
      from,
      to,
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
      INSERT INTO "AssetParameter" ("id", "entityType", "deviceId", "equipmentId", "parameterId", "isEnergyMeter", "updatedAt")
      SELECT 'ap_' || md5(COALESCE(tl."deviceId", '') || COALESCE(tl."equipmentId", '') || tl."parameterId"),
             tl."entityType", tl."deviceId", tl."equipmentId", tl."parameterId",
             (p."unit" ILIKE 'kw' AND p."name" ~* '(electric|power)'), NOW()
      FROM "LatestValue" tl
      JOIN "Parameter" p ON p."id" = tl."parameterId"
      WHERE tl."buildingId" = ${buildingId}
      ON CONFLICT DO NOTHING`;
    await this.prisma.$executeRaw(LINK_SOURCE_METERS_SQL(buildingId));
  }

  private async uploadInTransaction(
    user: AuthenticatedUser,
    dto: PredictedUploadDto,
  ) {
    const permissions = await this.assertCanImport(user);
    if (dto.kind === 'ENERGY' && !dto.scenarioType)
      throw new BadRequestException(
        'Choose Baseline or Proposed for energy data.',
      );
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

        const existing = await this.existingCount(db, dto, resolved, from, to);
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
            dto.scenarioType,
          );
        else if (dto.mode === 'UPDATE')
          deleted = await this.deleteOverlap(db, dto, resolved, from, to);

        // ---- insert -------------------------------------------------------
        let inserted = 0;
        const write = async (
          model: string,
          rows: Record<string, unknown>[],
        ) => {
          for (let i = 0; i < rows.length; i += BATCH) {
            const chunk = rows.slice(i, i + BATCH);
            // PredictedData numbers itself (BIGINT identity); other tables still use seqNo counters.
            if (model !== 'predictedData') {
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
              });
            });
            if (rows.length >= BATCH * 4)
              await write('predictedData', rows.splice(0));
          }
          await write('predictedData', rows);
        } else if (dto.kind === 'ENERGY') {
          const label =
            dto.scenarioType === 'BASELINE' ? 'Baseline' : 'Proposed';
          let scenario = await db.energyScenario.findFirst({
            where: {
              buildingId: dto.buildingId,
              scenarioType: dto.scenarioType,
            },
          });
          if (!scenario) {
            scenario = await db.energyScenario.create({
              data: {
                seqNo: await next('energyScenario'),
                name: `${label} model`,
                scenarioType: dto.scenarioType,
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
            scenarioType: dto.scenarioType ?? null,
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

        return { dataset, inserted, deleted, created };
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
  ) {
    if (dto.kind === 'ASSET') {
      let count = 0;
      for (const column of resolved) {
        const result = await db.predictedData.deleteMany({
          where: {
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
      const scenario = await db.energyScenario.findFirst({
        where: { buildingId: dto.buildingId, scenarioType: dto.scenarioType },
      });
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

  /** Removes every predicted value of a kind for the building. */
  private async deleteAll(
    db: Db,
    buildingId: string,
    kind: string,
    scenarioType?: string,
  ) {
    if (kind === 'ASSET') {
      const result = await db.predictedData.deleteMany({
        where: { buildingId },
      });
      return result.count;
    }
    if (kind === 'ENERGY') {
      const result = await db.energyScenarioResult.deleteMany({
        where: {
          scenario: { buildingId, ...(scenarioType ? { scenarioType } : {}) },
        },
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
        const deleted = await this.deleteAll(
          tx,
          dto.buildingId,
          dto.kind,
          dto.scenarioType,
        );
        await (tx as Db).predictedDataset.create({
          data: {
            organizationId: building.organizationId,
            buildingId: dto.buildingId,
            kind: dto.kind,
            scenarioType: dto.scenarioType ?? null,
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
