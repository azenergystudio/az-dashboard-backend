import { randomUUID } from 'crypto';

import { Prisma } from '../../generated/prisma/client';
import { getNextSeqNo } from './sequence.util';

/*
 * Helpers for sensors and lighting installations: the building's MISC room,
 * the default sensors, mapped rooms and removing an item's data. Raw SQL is
 * used for the columns and tables added in migration 20261228200000 so the
 * code does not depend on a freshly generated Prisma client.
 */

export const MISC_ROOM_NUMBER = 'MISC';

/** Sensors every new building gets (they can be edited or deleted). */
export const DEFAULT_SENSORS = [
  { tag: 'OCC-01', name: 'Occupancy', type: 'Occupancy Sensor', unit: 'yes/no' },
  { tag: 'DL-01', name: 'Daylight', type: 'Daylight Sensor', unit: 'yes/no' },
  { tag: 'RH-01', name: 'Relative Humidity', type: 'Relative Humidity Sensor', unit: '%' },
] as const;

/** Id of the building's "MISC – Miscellaneous" room, created (with a ground floor) when missing. */
export async function ensureMiscRoom(db: any, buildingId: string): Promise<string> {
  const existing = await db.room.findFirst({
    where: { roomNumber: { equals: MISC_ROOM_NUMBER, mode: 'insensitive' }, floor: { buildingId } },
    orderBy: { floor: { floorNumber: 'asc' } },
    select: { id: true },
  });
  if (existing) return existing.id;
  let floor = await db.floor.findFirst({
    where: { buildingId },
    orderBy: [{ floorNumber: 'asc' }],
    select: { id: true, floorNumber: true },
  });
  const ground = await db.floor.findFirst({ where: { buildingId, floorNumber: 0 }, select: { id: true } });
  if (ground) floor = ground;
  if (!floor)
    floor = await db.floor.create({
      data: { seqNo: await getNextSeqNo(db, 'floor'), name: 'Ground Floor', floorNumber: 0, buildingId },
      select: { id: true },
    });
  const room = await db.room.create({
    data: { seqNo: await getNextSeqNo(db, 'room'), name: 'Miscellaneous', roomNumber: MISC_ROOM_NUMBER, floorId: floor!.id },
    select: { id: true },
  });
  return room.id;
}

/** MISC room + the default sensors (skips tags that already exist in the building). */
export async function createDefaultSensors(db: any, buildingId: string) {
  const roomId = await ensureMiscRoom(db, buildingId);
  let seqNo = await getNextSeqNo(db, 'sensor');
  for (const s of DEFAULT_SENSORS) {
    const found = await db.sensor.findFirst({
      where: { tag: { equals: s.tag, mode: 'insensitive' }, room: { floor: { buildingId } } },
      select: { id: true },
    });
    if (found) continue;
    await db.sensor.create({ data: { seqNo: seqNo++, ...s, roomId } });
  }
}

export type MappedKind = 'sensor' | 'lighting';
const mapTable = (kind: MappedKind) =>
  kind === 'sensor'
    ? { table: Prisma.raw('"SensorRoomMapping"'), col: Prisma.raw('"sensorId"') }
    : { table: Prisma.raw('"LightingRoomMapping"'), col: Prisma.raw('"lightingInstallationId"') };

export async function getMappedRooms(db: any, kind: MappedKind, id: string) {
  const { table, col } = mapTable(kind);
  return db.$queryRaw`
    SELECT r."id", r."name", r."roomNumber", r."floorId"
    FROM ${table} m JOIN "Room" r ON r."id" = m."roomId"
    WHERE m.${col} = ${id}
    ORDER BY r."roomNumber"` as Promise<{ id: string; name: string; roomNumber: string; floorId: string }[]>;
}

/** Replace the mapped rooms of a sensor / lighting installation. */
export async function setMappedRooms(db: any, kind: MappedKind, id: string, roomIds: string[]) {
  const { table, col } = mapTable(kind);
  const wanted = [...new Set(roomIds.filter(Boolean))];
  if (wanted.length)
    await db.$executeRaw`DELETE FROM ${table} WHERE ${col} = ${id} AND "roomId" NOT IN (${Prisma.join(wanted)})`;
  else await db.$executeRaw`DELETE FROM ${table} WHERE ${col} = ${id}`;
  for (const roomId of wanted)
    await db.$executeRaw`
      INSERT INTO ${table} ("id", ${col}, "roomId") VALUES (${`rm_${randomUUID()}`}, ${id}, ${roomId})
      ON CONFLICT DO NOTHING`;
}

/** Predicted, ECM, live and latest values of one item (sensors / lighting have no FK cascade there). */
export async function deleteEntityData(db: any, entityId: string) {
  await db.$executeRaw`DELETE FROM "PredictedData" WHERE "entityId" = ${entityId}`;
  await db.$executeRaw`DELETE FROM "PredictedCategoryData" WHERE "entityId" = ${entityId}`;
  await db.$executeRaw`DELETE FROM "LiveData" WHERE "entityId" = ${entityId}`;
  await db.$executeRaw`DELETE FROM "LatestValue" WHERE "entityId" = ${entityId}`;
}

/** Tag and name of lighting installations (columns added by the migration). */
export async function lightingTags(db: any, ids: string[]) {
  if (!ids.length) return new Map<string, { tag: string | null; name: string | null }>();
  const rows: { id: string; tag: string | null; name: string | null }[] = await db.$queryRaw`
    SELECT "id", "tag", "name" FROM "LightingInstallation" WHERE "id" IN (${Prisma.join(ids)})`;
  return new Map(rows.map((r) => [r.id, { tag: r.tag, name: r.name }]));
}

export async function setLightingTag(db: any, id: string, tag: string | null, name: string | null) {
  await db.$executeRaw`UPDATE "LightingInstallation" SET "tag" = ${tag}, "name" = ${name} WHERE "id" = ${id}`;
}
