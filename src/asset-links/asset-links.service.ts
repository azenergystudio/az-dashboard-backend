import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { getNextSeqNo } from '../common/utils/sequence.util';
import { SetAssetParametersDto } from './dto/asset-links.dto';

type Kind = 'device' | 'equipment';

const parameterInclude = {
  parameter: {
    select: { id: true, name: true, unit: true, description: true },
  },
  endUse: { select: { id: true, name: true, unit: true } },
  sourceDevice: { select: { id: true, tag: true, name: true } },
} as const;

/**
 * Relations around a device / equipment that the management screens edit as
 * a whole set: rooms it is mapped to, devices attached to equipment, and the
 * parameters (points) it measures. Every call checks organization scope.
 */
@Injectable()
export class AssetLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  private async assertItem(user: AuthenticatedUser, kind: Kind, id: string) {
    return kind === 'device'
      ? this.tenancy.assertDevice(user, id)
      : this.tenancy.assertEquipment(user, id);
  }

  /** Building of an item (rooms and devices it links to must be in the same building). */
  private async buildingOfRoom(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { floor: { select: { buildingId: true } } },
    });
    return room?.floor.buildingId ?? null;
  }

  // ------------------------------------------------------------ room mappings

  async getRooms(user: AuthenticatedUser, kind: Kind, id: string) {
    await this.assertItem(user, kind, id);
    const rows =
      kind === 'device'
        ? await this.prisma.deviceRoomMapping.findMany({
            where: { deviceId: id },
            include: {
              room: {
                select: {
                  id: true,
                  name: true,
                  roomNumber: true,
                  floorId: true,
                },
              },
            },
          })
        : await this.prisma.equipmentRoomMapping.findMany({
            where: { equipmentId: id },
            include: {
              room: {
                select: {
                  id: true,
                  name: true,
                  roomNumber: true,
                  floorId: true,
                },
              },
            },
          });
    return rows.map((row: any) => row.room);
  }

  /** Replace the rooms an item is mapped to (its physical room is never a mapping). */
  async setRooms(
    user: AuthenticatedUser,
    kind: Kind,
    id: string,
    roomIds: string[],
  ) {
    const item = await this.assertItem(user, kind, id);
    const building = await this.buildingOfRoom(item.roomId);
    const wanted = [...new Set(roomIds)].filter(
      (roomId) => roomId !== item.roomId,
    );
    for (const roomId of wanted) {
      await this.tenancy.assertRoom(user, roomId);
      if ((await this.buildingOfRoom(roomId)) !== building)
        throw new BadRequestException(
          'Mapped rooms must be in the same building as the item.',
        );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(772021)) l`;
      if (kind === 'device') {
        await tx.deviceRoomMapping.deleteMany({
          where: { deviceId: id, roomId: { notIn: wanted } },
        });
        const have = new Set(
          (
            await tx.deviceRoomMapping.findMany({
              where: { deviceId: id },
              select: { roomId: true },
            })
          ).map((r) => r.roomId),
        );
        let seqNo = await getNextSeqNo(tx as any, 'deviceRoomMapping');
        for (const roomId of wanted)
          if (!have.has(roomId))
            await tx.deviceRoomMapping.create({
              data: { seqNo: seqNo++, deviceId: id, roomId },
            });
      } else {
        await tx.equipmentRoomMapping.deleteMany({
          where: { equipmentId: id, roomId: { notIn: wanted } },
        });
        const have = new Set(
          (
            await tx.equipmentRoomMapping.findMany({
              where: { equipmentId: id },
              select: { roomId: true },
            })
          ).map((r) => r.roomId),
        );
        let seqNo = await getNextSeqNo(tx as any, 'equipmentRoomMapping');
        for (const roomId of wanted)
          if (!have.has(roomId))
            await tx.equipmentRoomMapping.create({
              data: { seqNo: seqNo++, equipmentId: id, roomId },
            });
      }
    });
    return this.getRooms(user, kind, id);
  }

  // ------------------------------------------------------- equipment devices

  async getEquipmentDevices(user: AuthenticatedUser, equipmentId: string) {
    await this.tenancy.assertEquipment(user, equipmentId);
    const rows = await this.prisma.equipmentDevice.findMany({
      where: { equipmentId },
      include: {
        device: {
          select: {
            id: true,
            tag: true,
            name: true,
            roomId: true,
            deviceType: { select: { name: true } },
          },
        },
      },
    });
    return rows.map((row) => row.device);
  }

  async setEquipmentDevices(
    user: AuthenticatedUser,
    equipmentId: string,
    deviceIds: string[],
  ) {
    const equipment = await this.tenancy.assertEquipment(user, equipmentId);
    const building = await this.buildingOfRoom(equipment.roomId);
    const wanted = [...new Set(deviceIds)];
    for (const deviceId of wanted) {
      const device = await this.tenancy.assertDevice(user, deviceId);
      if ((await this.buildingOfRoom(device.roomId)) !== building)
        throw new BadRequestException(
          'Attached devices must be in the same building as the equipment.',
        );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(772021)) l`;
      await tx.equipmentDevice.deleteMany({
        where: { equipmentId, deviceId: { notIn: wanted } },
      });
      const have = new Set(
        (
          await tx.equipmentDevice.findMany({
            where: { equipmentId },
            select: { deviceId: true },
          })
        ).map((r) => r.deviceId),
      );
      let seqNo = await getNextSeqNo(tx as any, 'equipmentDevice');
      for (const deviceId of wanted)
        if (!have.has(deviceId))
          await tx.equipmentDevice.create({
            data: { seqNo: seqNo++, equipmentId, deviceId },
          });
    });
    return this.getEquipmentDevices(user, equipmentId);
  }

  // ---------------------------------------- single mapping rows (CRUD APIs)

  async listEquipmentDevices(
    user: AuthenticatedUser,
    query: { equipmentId?: string; deviceId?: string; buildingId?: string },
  ) {
    const scope = this.tenancy.inRoomWhere(user);
    return this.prisma.equipmentDevice.findMany({
      where: {
        ...(query.equipmentId ? { equipmentId: query.equipmentId } : {}),
        ...(query.deviceId ? { deviceId: query.deviceId } : {}),
        equipment: {
          ...scope,
          ...(query.buildingId
            ? { room: { floor: { buildingId: query.buildingId } } }
            : {}),
        },
      },
      include: {
        equipment: { select: { id: true, tag: true, name: true } },
        device: { select: { id: true, tag: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: 2000,
    });
  }

  async addEquipmentDevice(
    user: AuthenticatedUser,
    equipmentId: string,
    deviceId: string,
  ) {
    const current = (await this.getEquipmentDevices(user, equipmentId)).map(
      (d) => d.id,
    );
    if (current.includes(deviceId))
      throw new ConflictException(
        'This device is already attached to the equipment.',
      );
    await this.setEquipmentDevices(user, equipmentId, [...current, deviceId]);
    return this.prisma.equipmentDevice.findFirst({
      where: { equipmentId, deviceId },
    });
  }

  async removeEquipmentDevice(user: AuthenticatedUser, id: string) {
    const row = await this.prisma.equipmentDevice.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Mapping not found.');
    await this.tenancy.assertEquipment(user, row.equipmentId);
    await this.prisma.equipmentDevice.delete({ where: { id } });
    return { message: 'Device detached from equipment.' };
  }

  async listEquipmentRooms(
    user: AuthenticatedUser,
    query: { equipmentId?: string; roomId?: string; buildingId?: string },
  ) {
    const scope = this.tenancy.inRoomWhere(user);
    return this.prisma.equipmentRoomMapping.findMany({
      where: {
        ...(query.equipmentId ? { equipmentId: query.equipmentId } : {}),
        ...(query.roomId ? { roomId: query.roomId } : {}),
        equipment: {
          ...scope,
          ...(query.buildingId
            ? { room: { floor: { buildingId: query.buildingId } } }
            : {}),
        },
      },
      include: {
        equipment: {
          select: { id: true, tag: true, name: true, roomId: true },
        },
        room: {
          select: { id: true, name: true, roomNumber: true, floorId: true },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: 2000,
    });
  }

  async addEquipmentRoom(
    user: AuthenticatedUser,
    equipmentId: string,
    roomId: string,
  ) {
    const current = (await this.getRooms(user, 'equipment', equipmentId)).map(
      (r: any) => r.id,
    );
    if (current.includes(roomId))
      throw new ConflictException('Mapping already exists.');
    await this.setRooms(user, 'equipment', equipmentId, [...current, roomId]);
    return this.prisma.equipmentRoomMapping.findFirst({
      where: { equipmentId, roomId },
    });
  }

  async removeEquipmentRoom(user: AuthenticatedUser, id: string) {
    const row = await this.prisma.equipmentRoomMapping.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Mapping not found.');
    await this.tenancy.assertEquipment(user, row.equipmentId);
    await this.prisma.equipmentRoomMapping.delete({ where: { id } });
    return { message: 'Mapping deleted.' };
  }

  // -------------------------------------------------------------- parameters

  async getParameters(user: AuthenticatedUser, kind: Kind, id: string) {
    await this.assertItem(user, kind, id);
    return this.prisma.assetParameter.findMany({
      where: kind === 'device' ? { deviceId: id } : { equipmentId: id },
      include: parameterInclude,
      orderBy: [{ displayOrder: 'asc' }, { parameter: { name: 'asc' } }],
    });
  }

  /** All parameter mappings of a building (used by the live-data connection page and exports). */
  async buildingParameters(user: AuthenticatedUser, buildingId: string) {
    await this.tenancy.assertBuilding(user, buildingId);
    const inBuilding = { room: { floor: { buildingId } } };
    const rows: any[] = await this.prisma.assetParameter.findMany({
      where: { OR: [{ device: inBuilding }, { equipment: inBuilding }] },
      include: {
        ...parameterInclude,
        device: { select: { id: true, tag: true, name: true } },
        equipment: { select: { id: true, tag: true, name: true } },
      },
      orderBy: [{ entityType: 'asc' }, { createdAt: 'asc' }],
      take: 20000,
    });
    // Sensors and lighting installations (raw: columns added in 20261228200000).
    const extra = await this.prisma.$queryRaw<any[]>`
      SELECT ap."id", ap."entityType"::text AS "entityType", ap."parameterId", ap."isEnergyMeter", ap."pointName",
             ap."sensorId", ap."lightingInstallationId",
             json_build_object('id', p."id", 'name', p."name", 'unit', p."unit", 'description', p."description") AS parameter,
             CASE WHEN s."id" IS NOT NULL THEN json_build_object('id', s."id", 'tag', s."tag", 'name', s."name") END AS sensor,
             CASE WHEN li."id" IS NOT NULL THEN json_build_object('id', li."id", 'tag', COALESCE(li."tag", l."tag"), 'name', COALESCE(li."name", l."name")) END AS lighting
      FROM "AssetParameter" ap
      JOIN "Parameter" p ON p."id" = ap."parameterId"
      LEFT JOIN "Sensor" s ON s."id" = ap."sensorId"
      LEFT JOIN "LightingInstallation" li ON li."id" = ap."lightingInstallationId"
      LEFT JOIN "Lighting" l ON l."id" = li."lightingId"
      JOIN "Room" r ON r."id" = COALESCE(s."roomId", li."roomId")
      JOIN "Floor" f ON f."id" = r."floorId"
      WHERE f."buildingId" = ${buildingId}
      LIMIT 20000`;
    return [
      ...rows,
      ...extra.map((x) => ({
        ...x,
        deviceId: null,
        equipmentId: null,
        device: null,
        equipment: null,
        endUse: null,
        sourceDevice: null,
      })),
    ];
  }

  /** Replace the parameter set of a device / equipment. */
  async setParameters(
    user: AuthenticatedUser,
    kind: Kind,
    id: string,
    dto: SetAssetParametersDto,
  ) {
    await this.assertItem(user, kind, id);
    const ids = dto.items.map((i) => i.parameterId);
    if (new Set(ids).size !== ids.length)
      throw new BadRequestException('Each parameter can be added only once.');
    const found = await this.prisma.parameter.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    if (found.length !== ids.length)
      throw new BadRequestException('One or more parameters do not exist.');

    // Resolve end-use tags (create new ones by name).
    const endUseIds = new Map<string, string | null>();
    for (const item of dto.items) {
      if (item.endUseName?.trim()) {
        const name = item.endUseName.trim();
        let endUse = await this.prisma.energyEndUse.findFirst({
          where: { name: { equals: name, mode: 'insensitive' } },
          select: { id: true },
        });
        if (!endUse) {
          endUse = await this.prisma.energyEndUse.create({
            data: {
              seqNo: await getNextSeqNo(this.prisma, 'energyEndUse'),
              name,
              unit: 'kW',
              description: 'Created from parameter mapping',
            },
            select: { id: true },
          });
        }
        endUseIds.set(item.parameterId, endUse.id);
      } else if (item.endUseId) {
        const endUse = await this.prisma.energyEndUse.findUnique({
          where: { id: item.endUseId },
          select: { id: true },
        });
        if (!endUse) throw new BadRequestException('Unknown end use.');
        endUseIds.set(item.parameterId, endUse.id);
      } else endUseIds.set(item.parameterId, null);
    }

    // Source meters must be devices of the same building.
    const sourceIds = [
      ...new Set(
        dto.items.map((i) => i.sourceDeviceId).filter(Boolean) as string[],
      ),
    ];
    if (sourceIds.length) {
      const itemRoom =
        kind === 'device'
          ? await this.prisma.device.findUnique({
              where: { id },
              select: {
                room: { select: { floor: { select: { buildingId: true } } } },
              },
            })
          : await this.prisma.equipment.findUnique({
              where: { id },
              select: {
                room: { select: { floor: { select: { buildingId: true } } } },
              },
            });
      const buildingId = itemRoom?.room.floor.buildingId;
      const meters = await this.prisma.device.count({
        where: { id: { in: sourceIds }, room: { floor: { buildingId } } },
      });
      if (meters !== sourceIds.length)
        throw new BadRequestException(
          'The measuring meter must be a device of the same building.',
        );
    }

    const owner = kind === 'device' ? { deviceId: id } : { equipmentId: id };
    await this.prisma.$transaction(async (tx) => {
      await tx.assetParameter.deleteMany({
        where: { ...owner, parameterId: { notIn: ids } },
      });
      for (const [index, item] of dto.items.entries()) {
        const data = {
          endUseId: endUseIds.get(item.parameterId) ?? null,
          isEnergyMeter: Boolean(item.isEnergyMeter),
          pointName: item.pointName?.trim() || null,
          sourceDeviceId: item.sourceDeviceId || null,
          displayOrder: item.displayOrder ?? index,
          isActive: true,
        };
        const existing = await tx.assetParameter.findFirst({
          where: { ...owner, parameterId: item.parameterId },
          select: { id: true },
        });
        if (existing)
          await tx.assetParameter.update({ where: { id: existing.id }, data });
        else
          await tx.assetParameter.create({
            data: {
              ...owner,
              ...data,
              entityType: kind === 'device' ? 'DEVICE' : 'EQUIPMENT',
              parameterId: item.parameterId,
            },
          });
      }
      // A meter that measures an equipment parameter is an attached device of that equipment.
      if (kind === 'equipment')
        for (const deviceId of sourceIds) {
          const linked = await tx.equipmentDevice.findFirst({
            where: { equipmentId: id, deviceId },
            select: { id: true },
          });
          if (!linked)
            await tx.equipmentDevice.create({
              data: {
                equipmentId: id,
                deviceId,
                seqNo: await getNextSeqNo(tx, 'equipmentDevice'),
              },
            });
        }
    });
    return this.getParameters(user, kind, id);
  }

  endUses() {
    return this.prisma.energyEndUse.findMany({
      where: { isActive: true },
      select: { id: true, name: true, unit: true, description: true },
      orderBy: { name: 'asc' },
    });
  }

  // ------------------------------------------------------------ attachments

  /** Building and label of any asset (raw: works for every kind). */
  private async assetInfo(kind: string, id: string) {
    const table = { device: 'Device', equipment: 'Equipment', sensor: 'Sensor', lighting: 'LightingInstallation' }[kind];
    if (!table) throw new BadRequestException('Unknown asset kind.');
    const rows = await this.prisma.$queryRaw<{ buildingId: string }[]>`
      SELECT f."buildingId" FROM ${Prisma.raw(`"${table}"`)} x
      JOIN "Room" r ON r."id" = x."roomId" JOIN "Floor" f ON f."id" = r."floorId"
      WHERE x."id" = ${id}`;
    if (!rows.length) throw new NotFoundException('Item not found.');
    return rows[0];
  }

  /** Everything attached to an item: generic attachments plus equipment ↔ device. */
  async listAttachments(user: AuthenticatedUser, kind: string, id: string) {
    const { buildingId } = await this.assetInfo(kind, id);
    await this.tenancy.assertBuilding(user, buildingId);
    const links = await this.prisma.$queryRaw<{ id: string; kind: string; itemId: string }[]>`
      SELECT "id", CASE WHEN "aKind" = ${kind} AND "aId" = ${id} THEN "bKind" ELSE "aKind" END AS "kind",
             CASE WHEN "aKind" = ${kind} AND "aId" = ${id} THEN "bId" ELSE "aId" END AS "itemId"
      FROM "AssetAttachment" WHERE ("aKind" = ${kind} AND "aId" = ${id}) OR ("bKind" = ${kind} AND "bId" = ${id})`;
    const pairs: { id: string; kind: string; itemId: string; via: 'link' | 'equipment-device' }[] = links.map((l) => ({ ...l, via: 'link' as const }));
    if (kind === 'device') {
      const rows = await this.prisma.$queryRaw<{ id: string; itemId: string }[]>`SELECT "id", "equipmentId" AS "itemId" FROM "EquipmentDevice" WHERE "deviceId" = ${id}`;
      pairs.push(...rows.map((r) => ({ ...r, kind: 'equipment', via: 'equipment-device' as const })));
    }
    if (kind === 'equipment') {
      const rows = await this.prisma.$queryRaw<{ id: string; itemId: string }[]>`SELECT "id", "deviceId" AS "itemId" FROM "EquipmentDevice" WHERE "equipmentId" = ${id}`;
      pairs.push(...rows.map((r) => ({ ...r, kind: 'device', via: 'equipment-device' as const })));
    }
    const ids = (k: string) => pairs.filter((p) => p.kind === k).map((p) => p.itemId);
    const q = async (k: string, sql: (list: Prisma.Sql) => Prisma.Sql) => (ids(k).length ? this.prisma.$queryRaw<any[]>(sql(Prisma.join(ids(k)))) : []);
    const found = [
      ...(await q('device', (l) => Prisma.sql`SELECT d."id", d."tag", d."name", r."roomNumber", 'HVAC' AS "category" FROM "Device" d JOIN "Room" r ON r."id" = d."roomId" WHERE d."id" IN (${l})`)).map((x) => ({ ...x, kind: 'device' })),
      ...(await q('equipment', (l) => Prisma.sql`SELECT e."id", e."tag", e."name", r."roomNumber", e."category" FROM "Equipment" e JOIN "Room" r ON r."id" = e."roomId" WHERE e."id" IN (${l})`)).map((x) => ({ ...x, kind: 'equipment' })),
      ...(await q('sensor', (l) => Prisma.sql`SELECT s."id", s."tag", s."name", r."roomNumber", NULL AS "category" FROM "Sensor" s JOIN "Room" r ON r."id" = s."roomId" WHERE s."id" IN (${l})`)).map((x) => ({ ...x, kind: 'sensor' })),
      ...(await q('lighting', (l) => Prisma.sql`SELECT li."id", COALESCE(li."tag", lt."tag" || '-' || r."roomNumber") AS "tag", COALESCE(li."name", lt."name") AS "name", r."roomNumber", NULL AS "category" FROM "LightingInstallation" li JOIN "Lighting" lt ON lt."id" = li."lightingId" JOIN "Room" r ON r."id" = li."roomId" WHERE li."id" IN (${l})`)).map((x) => ({ ...x, kind: 'lighting' })),
    ];
    return pairs
      .map((p) => {
        const item = found.find((f) => f.kind === p.kind && f.id === p.itemId);
        return item ? { id: p.id, via: p.via, kind: p.kind, itemId: p.itemId, tag: item.tag, name: item.name, roomNumber: item.roomNumber, category: item.category } : null;
      })
      .filter(Boolean);
  }

  async addAttachment(user: AuthenticatedUser, a: { kind: string; id: string }, b: { kind: string; id: string }) {
    if (a.kind === b.kind && a.id === b.id) throw new BadRequestException('An item cannot be attached to itself.');
    const [ia, ib] = await Promise.all([this.assetInfo(a.kind, a.id), this.assetInfo(b.kind, b.id)]);
    if (ia.buildingId !== ib.buildingId) throw new BadRequestException('Both items must be in the same building.');
    await this.tenancy.assertBuilding(user, ia.buildingId);
    // Equipment ↔ device: the existing table, so the equipment pages show it too.
    if ((a.kind === 'equipment' && b.kind === 'device') || (a.kind === 'device' && b.kind === 'equipment')) {
      const [equipmentId, deviceId] = a.kind === 'equipment' ? [a.id, b.id] : [b.id, a.id];
      return this.addEquipmentDevice(user, equipmentId, deviceId);
    }
    // Stored once, in a fixed order, so A↔B and B↔A are the same link.
    const [x, y] = `${a.kind}:${a.id}` < `${b.kind}:${b.id}` ? [a, b] : [b, a];
    const exists = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "AssetAttachment" WHERE "aKind" = ${x.kind} AND "aId" = ${x.id} AND "bKind" = ${y.kind} AND "bId" = ${y.id}`;
    if (exists.length) throw new ConflictException('These items are already attached.');
    const id = randomUUID();
    await this.prisma.$executeRaw`
      INSERT INTO "AssetAttachment" ("id", "buildingId", "aKind", "aId", "bKind", "bId") VALUES (${id}, ${ia.buildingId}, ${x.kind}, ${x.id}, ${y.kind}, ${y.id})`;
    return { id };
  }

  async removeAttachment(user: AuthenticatedUser, id: string, via?: string) {
    if (via === 'equipment-device') return this.removeEquipmentDevice(user, id);
    const rows = await this.prisma.$queryRaw<{ buildingId: string }[]>`SELECT "buildingId" FROM "AssetAttachment" WHERE "id" = ${id}`;
    if (!rows.length) throw new NotFoundException('Attachment not found.');
    await this.tenancy.assertBuilding(user, rows[0].buildingId);
    await this.prisma.$executeRaw`DELETE FROM "AssetAttachment" WHERE "id" = ${id}`;
    return { deleted: true };
  }
}
