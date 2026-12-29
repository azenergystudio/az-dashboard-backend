import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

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
}
