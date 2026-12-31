import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { LatestValuesService } from '../readings/latest-values.service';
import { getNextSeqNo } from '../common/utils/sequence.util';
import {
  AdjustSeriesDto,
  DeleteSeriesDto,
  MoveSeriesDto,
  RenameEndUseDto,
  SeriesValuesQueryDto,
  UpdateValuesDto,
} from './dto/predicted-editor.dto';
import { canonicalParameterName } from '../common/utils/parameter-name.util';

type Kind = 'DEVICE' | 'EQUIPMENT' | 'SENSOR' | 'LIGHTING';

/**
 * Editing uploaded predicted data, so it can be lined up with the tags and
 * parameter names the live feed will use:
 *   - list every item + parameter series with its range;
 *   - move a series to another item and/or parameter (rename a parameter
 *     for one item only, or fix a wrong tag);
 *   - scale / offset / set values in a period, edit or delete single values;
 *   - delete a series or part of it;
 *   - rename an energy end use.
 * Renaming a device / equipment tag itself is done on the item (devices /
 * equipments endpoints) and applies to predicted and live data together.
 */
@Injectable()
export class PredictedEditorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly latestValues: LatestValuesService,
  ) {}

  private async item(
    buildingId: string,
    entityId: string,
  ): Promise<{ kind: Kind; id: string; tag: string }> {
    const where = { id: entityId, room: { floor: { buildingId } } };
    const device = await this.prisma.device.findFirst({
      where,
      select: { id: true, tag: true },
    });
    if (device) return { kind: 'DEVICE', ...device };
    const equipment = await this.prisma.equipment.findFirst({
      where,
      select: { id: true, tag: true },
    });
    if (equipment) return { kind: 'EQUIPMENT', ...equipment };
    const other = await this.prisma.$queryRaw<{ kind: string; id: string; tag: string }[]>`
      SELECT 'SENSOR' AS kind, s."id", s."tag" FROM "Sensor" s
        JOIN "Room" r ON r."id" = s."roomId" JOIN "Floor" f ON f."id" = r."floorId"
       WHERE s."id" = ${entityId} AND f."buildingId" = ${buildingId}
      UNION ALL
      SELECT 'LIGHTING', li."id", COALESCE(li."tag", li."id") FROM "LightingInstallation" li
        JOIN "Room" r ON r."id" = li."roomId" JOIN "Floor" f ON f."id" = r."floorId"
       WHERE li."id" = ${entityId} AND f."buildingId" = ${buildingId}`;
    if (other[0]) return other[0] as any;
    throw new NotFoundException(
      'Device / equipment / sensor / lighting not found in this building.',
    );
  }

  private range(from?: string, to?: string) {
    const parts: Prisma.Sql[] = [];
    if (from) parts.push(Prisma.sql`AND "recordedAt" >= ${new Date(from)}`);
    if (to) parts.push(Prisma.sql`AND "recordedAt" < ${new Date(to)}`);
    return parts.length ? Prisma.join(parts, ' ') : Prisma.empty;
  }

  // ------------------------------------------------------------------ list

  async series(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT t."entityType"::text AS "entityType", t."entityId", t."parameterId", COUNT(*)::int AS count,
             MIN(t."recordedAt") AS "from", MAX(t."recordedAt") AS "to",
             AVG(t."value") AS avg, MIN(t."value") AS min, MAX(t."value") AS max, SUM(t."value") AS sum
      FROM "PredictedData" t
      WHERE t."buildingId" = ${buildingId}
      GROUP BY 1, 2, 3`;
    const inBuilding = { room: { floor: { buildingId } } };
    const [devices, equipment, parameters, mappings, energy] =
      await Promise.all([
        this.prisma.device.findMany({
          where: inBuilding,
          select: {
            id: true,
            tag: true,
            name: true,
            room: { select: { roomNumber: true } },
            deviceType: { select: { name: true } },
          },
        }),
        this.prisma.equipment.findMany({
          where: inBuilding,
          select: {
            id: true,
            tag: true,
            name: true,
            room: { select: { roomNumber: true } },
            equipmentType: { select: { name: true } },
          },
        }),
        this.prisma.parameter.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.parameterId))] } },
          select: { id: true, name: true, unit: true },
        }),
        (this.prisma as any).assetParameter.findMany({
          where: { OR: [{ device: inBuilding }, { equipment: inBuilding }] },
          select: {
            deviceId: true,
            equipmentId: true,
            parameterId: true,
            pointName: true,
            isEnergyMeter: true,
            sourceDevice: { select: { id: true, tag: true } },
          },
        }),
        this.prisma.$queryRaw<any[]>`
        SELECT s."scenarioType" AS scenario, r."endUseId", e."name" AS "endUse", e."unit", COUNT(*)::int AS count,
               MIN(r."recordedAt") AS "from", MAX(r."recordedAt") AS "to", SUM(r."value") AS sum
        FROM "EnergyScenario" s JOIN "EnergyScenarioResult" r ON r."scenarioId" = s."id" JOIN "EnergyEndUse" e ON e."id" = r."endUseId"
        WHERE s."buildingId" = ${buildingId}
        GROUP BY 1, 2, 3, 4 ORDER BY 1, 3`,
      ]);
    const items = new Map<string, any>([
      ...devices.map(
        (d) =>
          [
            d.id,
            {
              tag: d.tag,
              name: d.name,
              room: d.room.roomNumber,
              type: d.deviceType.name,
            },
          ] as [string, any],
      ),
      ...equipment.map(
        (e) =>
          [
            e.id,
            {
              tag: e.tag,
              name: e.name,
              room: e.room.roomNumber,
              type: e.equipmentType.name,
            },
          ] as [string, any],
      ),
    ]);
    // Sensors and lighting installations.
    const extra = await this.prisma.$queryRaw<{ id: string; tag: string; name: string | null; room: string; type: string }[]>`
      SELECT s."id", s."tag", s."name", r."roomNumber" AS room, s."type" FROM "Sensor" s
        JOIN "Room" r ON r."id" = s."roomId" JOIN "Floor" f ON f."id" = r."floorId"
       WHERE f."buildingId" = ${buildingId}
      UNION ALL
      SELECT li."id", COALESCE(li."tag", l."tag"), COALESCE(li."name", l."name"), r."roomNumber", 'Lighting'
        FROM "LightingInstallation" li JOIN "Lighting" l ON l."id" = li."lightingId"
        JOIN "Room" r ON r."id" = li."roomId" JOIN "Floor" f ON f."id" = r."floorId"
       WHERE f."buildingId" = ${buildingId}`;
    for (const x of extra) items.set(x.id, { tag: x.tag, name: x.name, room: x.room, type: x.type });
    const params = new Map(parameters.map((p) => [p.id, p]));
    const map = new Map<string, any>(
      mappings.map((m: any) => [
        `${m.deviceId ?? m.equipmentId}|${m.parameterId}`,
        m,
      ]),
    );
    return {
      series: rows
        .map((r) => {
          const item = items.get(r.entityId);
          const parameter = params.get(r.parameterId);
          const mapping = map.get(`${r.entityId}|${r.parameterId}`);
          return {
            entityType: r.entityType,
            entityId: r.entityId,
            tag: item?.tag ?? '(deleted)',
            name: item?.name ?? null,
            room: item?.room ?? null,
            itemType: item?.type ?? null,
            parameterId: r.parameterId,
            parameter: parameter?.name ?? r.parameterId,
            unit: parameter?.unit ?? null,
            pointName: mapping?.pointName ?? null,
            isEnergyMeter: Boolean(mapping?.isEnergyMeter),
            sourceDevice: mapping?.sourceDevice ?? null,
            count: r.count,
            from: r.from,
            to: r.to,
            avg: Number(r.avg),
            min: Number(r.min),
            max: Number(r.max),
            sum: Number(r.sum),
          };
        })
        .sort(
          (a, b) =>
            a.tag.localeCompare(b.tag) ||
            a.parameter.localeCompare(b.parameter),
        ),
      energy: energy.map((e) => ({ ...e, sum: Number(e.sum) })),
    };
  }

  async values(user: AuthenticatedUser, query: SeriesValuesQueryDto) {
    await this.tenancy.assertBuilding(user, query.buildingId);
    const limit = Math.min(2000, Math.max(1, query.limit ?? 200));
    const offset = Math.max(0, query.offset ?? 0);
    const where = Prisma.sql`"buildingId" = ${query.buildingId} AND "entityId" = ${query.entityId} AND "parameterId" = ${query.parameterId} ${this.range(query.from, query.to)}`;
    const [rows, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<
        any[]
      >`SELECT "id"::text AS id, "recordedAt", "value", "source"::text AS "source" FROM "PredictedData" WHERE ${where} ORDER BY "recordedAt" LIMIT ${limit} OFFSET ${offset}`,
      this.prisma.$queryRaw<
        { total: number }[]
      >`SELECT COUNT(*)::int AS total FROM "PredictedData" WHERE ${where}`,
    ]);
    return { total, rows };
  }

  // ------------------------------------------------------------------ edit

  /** Move (re-tag / re-parameter) a series. */
  async move(user: AuthenticatedUser, dto: MoveSeriesDto) {
    await this.tenancy.assertBuilding(user, dto.buildingId);
    const source = await this.item(dto.buildingId, dto.entityId);
    const target = dto.targetEntityId
      ? await this.item(dto.buildingId, dto.targetEntityId)
      : source;

    let targetParameterId = dto.targetParameterId ?? dto.parameterId;
    if (dto.targetParameterName?.trim()) {
      const name = canonicalParameterName(dto.targetParameterName.trim());
      const existing = await this.prisma.parameter.findFirst({
        where: { name: { equals: name, mode: 'insensitive' } },
        select: { id: true },
      });
      if (existing) targetParameterId = existing.id;
      else {
        const sourceParameter = await this.prisma.parameter.findUnique({
          where: { id: dto.parameterId },
          select: { unit: true, description: true },
        });
        const created = await this.prisma.parameter.create({
          data: {
            seqNo: await getNextSeqNo(this.prisma, 'parameter'),
            name,
            unit: dto.targetUnit ?? sourceParameter?.unit ?? null,
            description: sourceParameter?.description ?? null,
          },
          select: { id: true },
        });
        targetParameterId = created.id;
      }
    }
    if (target.id === source.id && targetParameterId === dto.parameterId)
      throw new BadRequestException(
        'Choose another item or parameter to move the data to.',
      );

    const range = this.range(dto.from, dto.to);
    const overlap = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM "PredictedData" s
      WHERE s."entityId" = ${source.id} AND s."parameterId" = ${dto.parameterId} ${range}
        AND EXISTS (SELECT 1 FROM "PredictedData" t WHERE t."entityId" = ${target.id} AND t."parameterId" = ${targetParameterId} AND t."recordedAt" = s."recordedAt")`;
    if (overlap[0].n > 0 && !dto.overwrite)
      throw new ConflictException({
        message: `${target.tag} already has ${overlap[0].n} values for this parameter at the same times. Move again with "overwrite" to replace them.`,
        overlap: overlap[0].n,
      });

    const moved = await this.prisma.$transaction(
      async (tx) => {
        if (overlap[0].n > 0)
          await tx.$executeRaw`
            DELETE FROM "PredictedData" t
            WHERE t."entityId" = ${target.id} AND t."parameterId" = ${targetParameterId}
              AND t."recordedAt" IN (SELECT s."recordedAt" FROM "PredictedData" s WHERE s."entityId" = ${source.id} AND s."parameterId" = ${dto.parameterId} ${range})`;
        const count = await tx.$executeRaw`
          UPDATE "PredictedData" SET
            "entityType" = ${target.kind}::"AssetKind", "entityId" = ${target.id},
            "deviceId" = ${target.kind === 'DEVICE' ? target.id : null},
            "equipmentId" = ${target.kind === 'EQUIPMENT' ? target.id : null},
            "parameterId" = ${targetParameterId}
          WHERE "entityId" = ${source.id} AND "parameterId" = ${dto.parameterId} ${range}`;

        // Carry the parameter settings (end use, energy meter, point name, source meter) over.
        const mappingWhere = (kind: Kind, id: string, parameterId: string) =>
          kind === 'DEVICE'
            ? { deviceId_parameterId: { deviceId: id, parameterId } }
            : kind === 'EQUIPMENT'
              ? { equipmentId_parameterId: { equipmentId: id, parameterId } }
              : kind === 'SENSOR'
                ? { sensorId_parameterId: { sensorId: id, parameterId } }
                : { lightingInstallationId_parameterId: { lightingInstallationId: id, parameterId } };
        const old = await (tx as any).assetParameter.findUnique({
          where: mappingWhere(source.kind, source.id, dto.parameterId),
        });
        await (tx as any).assetParameter.upsert({
          where: mappingWhere(target.kind, target.id, targetParameterId),
          create: {
            entityType: target.kind,
            deviceId: target.kind === 'DEVICE' ? target.id : null,
            equipmentId: target.kind === 'EQUIPMENT' ? target.id : null,
            sensorId: target.kind === 'SENSOR' ? target.id : null,
            lightingInstallationId: target.kind === 'LIGHTING' ? target.id : null,
            parameterId: targetParameterId,
            endUseId: old?.endUseId ?? null,
            isEnergyMeter: old?.isEnergyMeter ?? false,
            pointName: old?.pointName ?? null,
            sourceDeviceId: old?.sourceDeviceId ?? null,
          },
          update: {},
        });
        if (old) {
          const [left] = await tx.$queryRaw<{ n: number }[]>`
            SELECT ((SELECT COUNT(*) FROM (SELECT 1 FROM "PredictedData" WHERE "entityId" = ${source.id} AND "parameterId" = ${dto.parameterId} LIMIT 1) a)
                  + (SELECT COUNT(*) FROM (SELECT 1 FROM "LiveData" WHERE "entityId" = ${source.id} AND "parameterId" = ${dto.parameterId} LIMIT 1) b))::int AS n`;
          if (!left.n)
            await (tx as any).assetParameter.delete({ where: { id: old.id } });
        }
        return count;
      },
      { timeout: 300_000 },
    );
    await this.latestValues.rebuild(dto.buildingId, 'PREDICTED');
    return {
      moved,
      replaced: dto.overwrite ? overlap[0].n : 0,
      target: {
        entityId: target.id,
        tag: target.tag,
        parameterId: targetParameterId,
      },
    };
  }

  async adjust(user: AuthenticatedUser, dto: AdjustSeriesDto) {
    await this.tenancy.assertBuilding(user, dto.buildingId);
    const expression =
      dto.operation === 'SCALE'
        ? Prisma.sql`"value" * ${dto.value}`
        : dto.operation === 'OFFSET'
          ? Prisma.sql`"value" + ${dto.value}`
          : Prisma.sql`${dto.value}::double precision`;
    const count = await this.prisma.$executeRaw`
      UPDATE "PredictedData" SET "value" = ${expression}, "source" = 'MANUAL'::"DataSource"
      WHERE "buildingId" = ${dto.buildingId} AND "entityId" = ${dto.entityId} AND "parameterId" = ${dto.parameterId} ${this.range(dto.from, dto.to)}`;
    await this.latestValues.rebuild(dto.buildingId, 'PREDICTED');
    return { updated: count };
  }

  async deleteSeries(user: AuthenticatedUser, dto: DeleteSeriesDto) {
    await this.tenancy.assertBuilding(user, dto.buildingId);
    const count = await this.prisma.$executeRaw`
      DELETE FROM "PredictedData"
      WHERE "buildingId" = ${dto.buildingId} AND "entityId" = ${dto.entityId} AND "parameterId" = ${dto.parameterId} ${this.range(dto.from, dto.to)}`;
    await this.latestValues.rebuild(dto.buildingId, 'PREDICTED');
    return { deleted: count };
  }

  /** Edit single values; value null deletes the value. */
  async updateValues(user: AuthenticatedUser, dto: UpdateValuesDto) {
    await this.tenancy.assertBuilding(user, dto.buildingId);
    let updated = 0;
    let deleted = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const item of dto.items) {
        const id = BigInt(item.id);
        if (item.value === null || item.value === undefined)
          deleted +=
            await tx.$executeRaw`DELETE FROM "PredictedData" WHERE "id" = ${id} AND "buildingId" = ${dto.buildingId}`;
        else
          updated +=
            await tx.$executeRaw`UPDATE "PredictedData" SET "value" = ${item.value}, "source" = 'MANUAL'::"DataSource" WHERE "id" = ${id} AND "buildingId" = ${dto.buildingId}`;
      }
    });
    await this.latestValues.rebuild(dto.buildingId, 'PREDICTED');
    return { updated, deleted };
  }

  /** End uses are a shared catalog: renaming changes the name for every building. */
  async renameEndUse(user: AuthenticatedUser, dto: RenameEndUseDto) {
    await this.tenancy.assertBuilding(user, dto.buildingId);
    const used = await this.prisma.energyScenarioResult.findFirst({
      where: {
        endUseId: dto.endUseId,
        scenario: { buildingId: dto.buildingId },
      },
      select: { id: true },
    });
    if (!used)
      throw new NotFoundException('End use not used in this building.');
    const name = dto.name.trim();
    const clash = await this.prisma.energyEndUse.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        NOT: { id: dto.endUseId },
      },
      select: { id: true },
    });
    if (clash)
      throw new BadRequestException(
        `An end use called "${name}" already exists.`,
      );
    return this.prisma.energyEndUse.update({
      where: { id: dto.endUseId },
      data: { name },
      select: { id: true, name: true },
    });
  }
}
