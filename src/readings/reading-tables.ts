import { Prisma } from '../generated/prisma/client';

/**
 * Predicted and live values are stored in two tables:
 *   PredictedData — model values uploaded from CSV / Excel (or entered by hand)
 *   LiveData      — measured values from the BMS gateway / Digital Twin
 * The `source` column inside each table only says HOW a row arrived.
 */
export type ReadingKind = 'LIVE' | 'PREDICTED';

/** Sources that are written to LiveData; every other source goes to PredictedData. */
export const LIVE_SOURCES = ['DIGITAL_TWIN', 'API'];
export const PREDICTED_SOURCES = ['DIGITAL_DELIVERY', 'IMPORT', 'MANUAL'];
export const isLiveSource = (source: string) => LIVE_SOURCES.includes(source);
export const kindOfSource = (source: string): ReadingKind =>
  isLiveSource(source) ? 'LIVE' : 'PREDICTED';

export const LIVE_TABLE = Prisma.raw('"LiveData"');
export const PREDICTED_TABLE = Prisma.raw('"PredictedData"');
export const tableFor = (kind: ReadingKind) =>
  kind === 'LIVE' ? LIVE_TABLE : PREDICTED_TABLE;

/**
 * Both tables as one row set with a `kind` column, for the few queries that
 * need live and predicted side by side. PostgreSQL pushes WHERE conditions
 * into each half, so the per-table indexes are still used.
 */
export const ALL_READINGS = Prisma.raw(`(
  SELECT "id", "buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "recordedAt", "value", "quality", "source", 'LIVE'::text AS "kind" FROM "LiveData"
  UNION ALL
  SELECT "id", "buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "recordedAt", "value", NULL::text AS "quality", "source", 'PREDICTED'::text AS "kind" FROM "PredictedData"
)`);

/** Rows ready for createMany on either table. */
export type ReadingRow = {
  buildingId: string;
  entityType: 'DEVICE' | 'EQUIPMENT' | 'SENSOR' | 'LIGHTING';
  /** Needed for sensors / lighting (they have no deviceId / equipmentId). */
  entityId?: string | null;
  deviceId: string | null;
  equipmentId: string | null;
  parameterId: string;
  recordedAt: Date;
  value: number;
  quality?: string | null;
  source: string;
};

/** Writes rows to the right table (duplicates — same item, parameter and time — are skipped). */
export async function insertReadings(db: any, rows: ReadingRow[]) {
  const live = rows.filter((row) => isLiveSource(row.source));
  const predicted = rows.filter((row) => !isLiveSource(row.source));
  let inserted = 0;
  const shape = (row: ReadingRow, withQuality: boolean) => ({
    buildingId: row.buildingId,
    entityType: row.entityType,
    entityId: (row.entityId ?? row.deviceId ?? row.equipmentId)!,
    deviceId: row.deviceId,
    equipmentId: row.equipmentId,
    parameterId: row.parameterId,
    recordedAt: row.recordedAt,
    value: row.value,
    source: row.source,
    ...(withQuality ? { quality: row.quality ?? 'GOOD' } : {}),
  });
  if (live.length)
    inserted += (
      await db.liveData.createMany({
        data: live.map((row) => shape(row, true)),
        skipDuplicates: true,
      })
    ).count;
  if (predicted.length)
    inserted += (
      await db.predictedData.createMany({
        data: predicted.map((row) => shape(row, false)),
        skipDuplicates: true,
      })
    ).count;
  return inserted;
}

/**
 * Equipment with exactly one attached meter: its electrical "kW" parameters
 * (fan / compressor / motor input …) are measured by that meter, unless set.
 */
export const LINK_SOURCE_METERS_SQL = (buildingId: string) => Prisma.sql`
  UPDATE "AssetParameter" ap SET "sourceDeviceId" = one."deviceId", "updatedAt" = NOW()
  FROM (
    SELECT ed."equipmentId", MIN(ed."deviceId") AS "deviceId"
    FROM "EquipmentDevice" ed
    JOIN "Equipment" e ON e."id" = ed."equipmentId"
    JOIN "Room" r ON r."id" = e."roomId"
    JOIN "Floor" f ON f."id" = r."floorId"
    WHERE f."buildingId" = ${buildingId}
    GROUP BY ed."equipmentId"
    HAVING COUNT(*) = 1
  ) one, "Parameter" p
  WHERE ap."equipmentId" = one."equipmentId" AND p."id" = ap."parameterId"
    AND ap."sourceDeviceId" IS NULL AND p."unit" ILIKE 'kw'`;
