import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type Row = Record<string, string>;
const txt = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/**
 * Super admin: an organization (or one building) written out in the Bulk Import
 * "hierarchy" columns, so the same file can be imported on another deployment
 * (e.g. the client's own server) without changes. One row per item (device,
 * equipment, sensor, light fitting); rooms, floors and buildings without items get
 * a row of their own so nothing is lost. The lighting catalog (fittings with their
 * wattage) comes as a second table, to import first.
 */
@Injectable()
export class StructureExportService {
  constructor(private readonly prisma: PrismaService) {}

  async export(organizationId?: string, buildingId?: string) {
    if (!organizationId && !buildingId) throw new BadRequestException('Choose an organization or a building.');
    const building = buildingId
      ? (await this.prisma.$queryRaw<{ id: string; organizationId: string }[]>`SELECT "id", "organizationId" FROM "Building" WHERE "id" = ${buildingId}`)[0]
      : null;
    if (buildingId && !building) throw new NotFoundException('Building not found.');
    const orgId = building?.organizationId ?? organizationId!;
    const [org] = await this.prisma.$queryRaw<{ name: string; email: string | null; phone: string | null; address: string | null }[]>`
      SELECT "name", "email", "phone", "address" FROM "Organization" WHERE "id" = ${orgId}`;
    if (!org) throw new NotFoundException('Organization not found.');

    const buildings = await this.prisma.$queryRaw<any[]>`
      SELECT * FROM "Building" WHERE "organizationId" = ${orgId} AND "isActive" = true ${buildingId ? Prisma.sql`AND "id" = ${buildingId}` : Prisma.empty} ORDER BY "name"`;
    const bIds = buildings.map((b) => b.id);
    if (!bIds.length) return { organization: org.name, building: null, hierarchy: [], lighting: [] };
    const floors = await this.prisma.$queryRaw<any[]>`SELECT * FROM "Floor" WHERE "buildingId" = ANY(${bIds}) AND "isActive" = true ORDER BY "floorNumber", "name"`;
    const fIds = floors.map((f) => f.id);
    const rooms = fIds.length ? await this.prisma.$queryRaw<any[]>`SELECT * FROM "Room" WHERE "floorId" = ANY(${fIds}) AND "isActive" = true ORDER BY "roomNumber"` : [];
    const rIds = rooms.map((r) => r.id);
    const none = !rIds.length;
    const devices = none ? [] : await this.prisma.$queryRaw<any[]>`
      SELECT d.*, t."name" AS "typeName", p."tag" AS "parentTag" FROM "Device" d JOIN "DeviceType" t ON t."id" = d."deviceTypeId"
      LEFT JOIN "Device" p ON p."id" = d."parentDeviceId" WHERE d."roomId" = ANY(${rIds}) AND d."isActive" = true ORDER BY d."tag"`;
    const equipment = none ? [] : await this.prisma.$queryRaw<any[]>`
      SELECT e.*, t."name" AS "typeName" FROM "Equipment" e JOIN "EquipmentType" t ON t."id" = e."equipmentTypeId"
      WHERE e."roomId" = ANY(${rIds}) AND e."isActive" = true ORDER BY e."tag"`;
    const sensors = none ? [] : await this.prisma.$queryRaw<any[]>`SELECT * FROM "Sensor" WHERE "roomId" = ANY(${rIds}) ORDER BY "tag"`;
    const lights = none ? [] : await this.prisma.$queryRaw<any[]>`
      SELECT li.*, l."tag" AS "fittingTag", l."name" AS "fittingName" FROM "LightingInstallation" li JOIN "Lighting" l ON l."id" = li."lightingId"
      WHERE li."roomId" = ANY(${rIds}) ORDER BY li."tag"`;
    const devConnected = devices.length ? await this.prisma.$queryRaw<{ id: string; roomNumber: string }[]>`
      SELECT m."deviceId" AS id, r."roomNumber" FROM "DeviceRoomMapping" m JOIN "Room" r ON r."id" = m."roomId" WHERE m."deviceId" = ANY(${devices.map((d) => d.id)})` : [];
    const eqConnected = equipment.length ? await this.prisma.$queryRaw<{ id: string; roomNumber: string }[]>`
      SELECT m."equipmentId" AS id, r."roomNumber" FROM "EquipmentRoomMapping" m JOIN "Room" r ON r."id" = m."roomId" WHERE m."equipmentId" = ANY(${equipment.map((e) => e.id)})` : [];
    const eqMeters = equipment.length ? await this.prisma.$queryRaw<{ id: string; tag: string }[]>`
      SELECT m."equipmentId" AS id, d."tag" FROM "EquipmentDevice" m JOIN "Device" d ON d."id" = m."deviceId" WHERE m."equipmentId" = ANY(${equipment.map((e) => e.id)})` : [];
    const group = (rows: { id: string }[], value: (r: any) => string) => {
      const m = new Map<string, string[]>();
      for (const r of rows) m.set(r.id, [...(m.get(r.id) ?? []), value(r)]);
      return m;
    };
    const dConn = group(devConnected, (r) => r.roomNumber);
    const eConn = group(eqConnected, (r) => r.roomNumber);
    const eMet = group(eqMeters, (r) => r.tag);

    const orgCols: Row = { organization_name: org.name, organization_email: txt(org.email), organization_phone: txt(org.phone), organization_address: txt(org.address) };
    const bCols = (b: any): Row => ({
      building_name: b.name,
      building_type: txt(b.buildingType),
      building_description: txt(b.description),
      gross_floor_area: txt(b.grossFloorArea),
      net_floor_area: txt(b.netFloorArea),
      tenant_area: txt(b.tenantArea),
      landlord_area: txt(b.landlordArea),
      latitude: txt(b.latitude),
      longitude: txt(b.longitude),
      timezone: txt(b.timezone),
    });
    const fCols = (f: any): Row => ({ floor_name: f.name, floor_number: txt(f.floorNumber), floor_area: txt(f.grossFloorArea) });
    const rCols = (r: any): Row => ({ room_number: r.roomNumber, room_name: r.name, room_area: txt(r.area) });

    const out: Row[] = [];
    for (const b of buildings) {
      const bFloors = floors.filter((f) => f.buildingId === b.id);
      if (!bFloors.length) out.push({ ...orgCols, ...bCols(b) });
      for (const f of bFloors) {
        const fRooms = rooms.filter((r) => r.floorId === f.id);
        if (!fRooms.length) out.push({ ...orgCols, ...bCols(b), ...fCols(f) });
        for (const r of fRooms) {
          const base = { ...orgCols, ...bCols(b), ...fCols(f), ...rCols(r) };
          const items: Row[] = [
            ...devices.filter((d) => d.roomId === r.id).map((d) => ({
              device_tag: d.tag,
              device_name: txt(d.name),
              device_type: d.typeName,
              device_manufacturer: txt(d.manufacturer),
              device_model: txt(d.model),
              device_serial_number: txt(d.serialNumber),
              device_protocol: txt(d.protocol),
              device_ip_address: txt(d.ipAddress),
              device_connected_rooms: (dConn.get(d.id) ?? []).join(';'),
              device_parent_tag: txt(d.parentTag),
            })),
            ...equipment.filter((e) => e.roomId === r.id).map((e) => ({
              equipment_tag: e.tag,
              equipment_name: txt(e.name),
              equipment_type: e.typeName,
              equipment_category: txt(e.category ?? 'HVAC'),
              equipment_manufacturer: txt(e.manufacturer),
              equipment_model: txt(e.model),
              equipment_serial_number: txt(e.serialNumber),
              equipment_connected_rooms: (eConn.get(e.id) ?? []).join(';'),
              equipment_meters: (eMet.get(e.id) ?? []).join(';'),
            })),
            ...sensors.filter((s) => s.roomId === r.id).map((s) => ({ sensor_tag: s.tag, sensor_name: txt(s.name), sensor_type: txt(s.type), sensor_unit: txt(s.unit) })),
            ...lights.filter((l) => l.roomId === r.id).map((l) => ({
              lighting_tag: l.fittingTag,
              lighting_name: txt(l.fittingName),
              lighting_install_tag: txt(l.tag),
              lighting_install_name: txt(l.name),
              lighting_quantity: txt(l.quantity),
            })),
          ];
          if (!items.length) out.push(base);
          for (const it of items) out.push({ ...base, ...it });
        }
      }
    }
    const lightingIds = [...new Set(lights.map((l) => l.lightingId))];
    const fittings = lightingIds.length
      ? await this.prisma.$queryRaw<any[]>`SELECT "tag", "name", "wattage", "manufacturer", "model" FROM "Lighting" WHERE "id" = ANY(${lightingIds}) ORDER BY "tag"`
      : [];
    return {
      organization: org.name,
      building: buildingId ? buildings[0]?.name ?? null : null,
      hierarchy: out,
      lighting: fittings.map((l) => ({ tag: l.tag, name: l.name, wattage: txt(l.wattage), manufacturer: txt(l.manufacturer), model: txt(l.model) })),
    };
  }
}
