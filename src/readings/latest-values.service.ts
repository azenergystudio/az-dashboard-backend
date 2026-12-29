import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { ReadingKind, isLiveSource, tableFor } from './reading-tables';

export type LatestRow = {
  buildingId: string;
  entityType: 'DEVICE' | 'EQUIPMENT' | 'SENSOR' | 'LIGHTING';
  /** Needed for sensors / lighting (they have no deviceId / equipmentId). */
  entityId?: string | null;
  deviceId: string | null;
  equipmentId: string | null;
  parameterId: string;
  value: number;
  quality: string | null;
  source: string;
  recordedAt: Date;
};

/**
 * Keeps LatestValue (one row per item + parameter + LIVE/PREDICTED) in step
 * with LiveData / PredictedData. Live ingestion calls upsert() for every batch;
 * predicted uploads call rebuild() for their building.
 */
@Injectable()
export class LatestValuesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Insert or move forward the latest value; older readings never overwrite newer ones. */
  async upsert(rows: LatestRow[], db: any = this.prisma) {
    if (!rows.length) return;
    const newest = new Map<string, LatestRow>();
    for (const row of rows) {
      const kind = isLiveSource(row.source) ? 'LIVE' : 'PREDICTED';
      const key = `${row.entityId ?? row.deviceId ?? row.equipmentId}|${row.parameterId}|${kind}`;
      const current = newest.get(key);
      if (!current || current.recordedAt < row.recordedAt) newest.set(key, row);
    }
    const list = [...newest.values()];
    for (let i = 0; i < list.length; i += 1000) {
      const chunk = list.slice(i, i + 1000);
      const values = chunk.map((row) => {
        const entityId = row.entityId ?? row.deviceId ?? row.equipmentId!;
        const kind = isLiveSource(row.source) ? 'LIVE' : 'PREDICTED';
        return Prisma.sql`(${`lv_${entityId}_${row.parameterId}_${kind}`}, ${row.buildingId}, ${row.entityType}::"AssetKind", ${entityId}, ${row.deviceId}, ${row.equipmentId},
          ${row.parameterId}, ${kind}, ${row.value}, ${row.quality}, ${row.source}::"DataSource", ${row.recordedAt}, NOW())`;
      });
      await db.$executeRaw`
        INSERT INTO "LatestValue" ("id", "buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "kind", "value", "quality", "source", "recordedAt", "updatedAt")
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("entityId", "parameterId", "kind") DO UPDATE SET
          "value" = EXCLUDED."value", "quality" = EXCLUDED."quality", "source" = EXCLUDED."source",
          "recordedAt" = EXCLUDED."recordedAt", "buildingId" = EXCLUDED."buildingId", "updatedAt" = NOW()
        WHERE "LatestValue"."recordedAt" <= EXCLUDED."recordedAt"`;
    }
  }

  /** Recompute latest values of one kind for a building (after bulk uploads / deletes). */
  async rebuild(buildingId: string, kind: ReadingKind, db: any = this.prisma) {
    const quality =
      kind === 'LIVE' ? Prisma.sql`t."quality"` : Prisma.sql`NULL::text`;
    await db.$executeRaw`DELETE FROM "LatestValue" WHERE "buildingId" = ${buildingId} AND "kind" = ${kind}`;
    await db.$executeRaw`
      INSERT INTO "LatestValue" ("id", "buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "kind", "value", "quality", "source", "recordedAt", "updatedAt")
      SELECT DISTINCT ON (t."entityId", t."parameterId")
             'lv_' || t."entityId" || '_' || t."parameterId" || '_' || ${kind}, t."buildingId", t."entityType", t."entityId", t."deviceId", t."equipmentId",
             t."parameterId", ${kind}, t."value", ${quality}, t."source", t."recordedAt", NOW()
      FROM ${tableFor(kind)} t
      WHERE t."buildingId" = ${buildingId}
      ORDER BY t."entityId", t."parameterId", t."recordedAt" DESC
      ON CONFLICT ("entityId", "parameterId", "kind") DO NOTHING`;
  }
}
