import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { LatestValuesService } from '../readings/latest-values.service';
import { getNextSeqNo } from '../common/utils/sequence.util';
import { CreateIngestionKeyDto, LiveIngestDto } from './dto/ingestion.dto';
import { hashKey } from './ingest-key.guard';
import { canonicalParameterName } from '../common/utils/parameter-name.util';

type Item = {
  kind: 'DEVICE' | 'EQUIPMENT';
  id: string;
  tag: string;
  buildingId: string;
};
type Scope = {
  at: number;
  items: Map<string, Item>; // by id
  byTag: Map<string, Item[]>; // lower-cased tag (device:/equipment: prefixed)
  mappings: Map<string, { id: string; endUseId: string | null }>; // `${itemId}|${parameterId}`
  points: Map<string, { itemId: string; parameterId: string }>;
  parameters: Map<string, string>; // lower-cased name -> id
  parameterIds: Set<string>;
};

const CACHE_MS = 60_000;
const MAX_FUTURE_MS = 5 * 60_000;

/**
 * Live data path:  gateway → POST /ingest/live-data → LiveData table (full
 * history, newest-first indexes) + LatestValue (current values).
 */
@Injectable()
export class IngestionService {
  private cache = new Map<string, Scope>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly latestValues: LatestValuesService,
  ) {}

  // ------------------------------------------------------------------ keys

  async listKeys(user: AuthenticatedUser, organizationId?: string) {
    // Organization boundary plus support lock (super admins don't see locked organizations).
    const keys = await (this.prisma as any).ingestionKey.findMany({
      where: this.tenancy.organizationFilter(user, organizationId),
      include: {
        organization: { select: { id: true, name: true } },
        building: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return keys.map(({ keyHash: _hash, ...key }: any) => ({
      ...key,
      totalReadings: Number(key.totalReadings),
    }));
  }

  async createKey(user: AuthenticatedUser, dto: CreateIngestionKeyDto) {
    const organizationId = await this.tenancy.requireOrganizationId(
      user,
      dto.organizationId,
    );
    if (dto.buildingId) {
      const building = await this.tenancy.assertBuilding(user, dto.buildingId);
      if (
        (building as any).organizationId &&
        (building as any).organizationId !== organizationId
      )
        throw new BadRequestException(
          'Building belongs to another organization.',
        );
    }
    const secret = `azk_${randomBytes(30).toString('base64url')}`;
    const key = await (this.prisma as any).ingestionKey.create({
      data: {
        name: dto.name.trim(),
        organizationId,
        buildingId: dto.buildingId ?? null,
        prefix: secret.slice(0, 12),
        keyHash: hashKey(secret),
        createdById: user.id,
      },
    });
    const { keyHash: _hash, ...rest } = key;
    // The secret is returned once and never stored.
    return { ...rest, totalReadings: 0, key: secret };
  }

  async revokeKey(user: AuthenticatedUser, id: string) {
    const key = await (this.prisma as any).ingestionKey.findUnique({
      where: { id },
    });
    if (!key) throw new NotFoundException('Key not found.');
    await this.tenancy.assertOrganization(user, key.organizationId);
    await (this.prisma as any).ingestionKey.update({
      where: { id },
      data: { isActive: false, revokedAt: new Date() },
    });
    return { message: 'Key revoked.' };
  }

  // ---------------------------------------------------------------- ingest

  private async scope(
    organizationId: string,
    buildingId: string | null,
  ): Promise<Scope> {
    const cacheKey = `${organizationId}|${buildingId ?? '*'}`;
    const hit = this.cache.get(cacheKey);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit;

    const where = buildingId
      ? { room: { floor: { buildingId } } }
      : { room: { floor: { building: { organizationId } } } };
    const select = {
      id: true,
      tag: true,
      room: { select: { floor: { select: { buildingId: true } } } },
    };
    const [devices, equipment, parameters] = await Promise.all([
      this.prisma.device.findMany({
        where: { ...where, isActive: true },
        select,
      }),
      this.prisma.equipment.findMany({
        where: { ...where, isActive: true },
        select,
      }),
      this.prisma.parameter.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
      }),
    ]);
    const items = new Map<string, Item>();
    const byTag = new Map<string, Item[]>();
    const add = (kind: Item['kind'], row: any) => {
      const item: Item = {
        kind,
        id: row.id,
        tag: row.tag,
        buildingId: row.room.floor.buildingId,
      };
      items.set(item.id, item);
      const key = `${kind}:${row.tag.toLowerCase()}`;
      byTag.set(key, [...(byTag.get(key) ?? []), item]);
    };
    devices.forEach((d) => add('DEVICE', d));
    equipment.forEach((e) => add('EQUIPMENT', e));

    const ids = [...items.keys()];
    const mappingRows = ids.length
      ? await (this.prisma as any).assetParameter.findMany({
          where: {
            OR: [{ deviceId: { in: ids } }, { equipmentId: { in: ids } }],
          },
          select: {
            id: true,
            deviceId: true,
            equipmentId: true,
            parameterId: true,
            pointName: true,
            endUseId: true,
          },
        })
      : [];
    const mappings = new Map<string, { id: string; endUseId: string | null }>();
    const points = new Map<string, { itemId: string; parameterId: string }>();
    for (const row of mappingRows) {
      const itemId = row.deviceId ?? row.equipmentId;
      mappings.set(`${itemId}|${row.parameterId}`, {
        id: row.id,
        endUseId: row.endUseId,
      });
      if (row.pointName)
        points.set(row.pointName, { itemId, parameterId: row.parameterId });
    }
    const scope: Scope = {
      at: Date.now(),
      items,
      byTag,
      mappings,
      points,
      parameters: new Map(parameters.map((p) => [p.name.toLowerCase(), p.id])),
      parameterIds: new Set(parameters.map((p) => p.id)),
    };
    this.cache.set(cacheKey, scope);
    return scope;
  }

  async ingest(key: any, dto: LiveIngestDto, ip?: string) {
    let buildingId: string | null = key.buildingId ?? null;
    if (dto.buildingId) {
      if (buildingId && dto.buildingId !== buildingId)
        throw new ForbiddenException(
          'This key is limited to another building.',
        );
      const building = await this.prisma.building.findFirst({
        where: { id: dto.buildingId, organizationId: key.organizationId },
        select: { id: true },
      });
      if (!building)
        throw new ForbiddenException('Building not found for this key.');
      buildingId = building.id;
    }
    const scope = await this.scope(key.organizationId, buildingId);
    const now = Date.now();
    const source = dto.source ?? 'API';

    const rows: any[] = [];
    const errors: { index: number; reason: string }[] = [];
    const register = new Map<
      string,
      { item: Item; parameterId: string; endUse?: string }
    >();
    const endUseUpdates = new Map<string, string>(); // mappingId -> end-use name
    const reject = (index: number, reason: string) =>
      errors.push({ index, reason });

    dto.readings.forEach((reading, index) => {
      let item: Item | undefined;
      let parameterId: string | undefined;

      if (reading.point) {
        const hit = scope.points.get(reading.point);
        if (!hit) return reject(index, `Unknown point "${reading.point}".`);
        item = scope.items.get(hit.itemId);
        parameterId = hit.parameterId;
      } else {
        if (reading.deviceId || reading.equipmentId)
          item = scope.items.get((reading.deviceId ?? reading.equipmentId)!);
        else if (reading.deviceTag || reading.equipmentTag) {
          const kind = reading.deviceTag ? 'DEVICE' : 'EQUIPMENT';
          const matches =
            scope.byTag.get(
              `${kind}:${(reading.deviceTag ?? reading.equipmentTag)!.toLowerCase()}`,
            ) ?? [];
          if (matches.length > 1)
            return reject(
              index,
              `Tag "${reading.deviceTag ?? reading.equipmentTag}" exists in several buildings; send buildingId.`,
            );
          item = matches[0];
        } else
          return reject(
            index,
            'Send point, or deviceTag/equipmentTag (or id) with parameter.',
          );
        if (!item)
          return reject(index, 'Device / equipment not found for this key.');
        if (reading.parameterId)
          parameterId = scope.parameterIds.has(reading.parameterId)
            ? reading.parameterId
            : undefined;
        else if (reading.parameter)
          parameterId =
            scope.parameters.get(reading.parameter.trim().toLowerCase()) ??
            scope.parameters.get(canonicalParameterName(reading.parameter.trim()).toLowerCase());
        if (!parameterId)
          return reject(
            index,
            `Parameter "${reading.parameter ?? reading.parameterId}" is not in the parameter catalog.`,
          );
      }
      if (!item || !parameterId)
        return reject(index, 'Could not resolve the reading.');

      const at = reading.recordedAt
        ? new Date(reading.recordedAt)
        : new Date(now);
      if (Number.isNaN(at.getTime()))
        return reject(index, 'Invalid recordedAt.');
      if (at.getTime() > now + MAX_FUTURE_MS)
        return reject(index, 'recordedAt is in the future.');

      const mapKey = `${item.id}|${parameterId}`;
      const mapping = scope.mappings.get(mapKey);
      if (!mapping)
        register.set(mapKey, { item, parameterId, endUse: reading.endUse });
      else if (reading.endUse) endUseUpdates.set(mapping.id, reading.endUse);

      rows.push({
        entityType: item.kind,
        entityId: item.id,
        deviceId: item.kind === 'DEVICE' ? item.id : null,
        equipmentId: item.kind === 'EQUIPMENT' ? item.id : null,
        parameterId,
        recordedAt: at,
        value: reading.value,
        quality: reading.quality ?? 'GOOD',
        source,
        buildingId: item.buildingId,
      });
    });

    // End-use tags: resolve names once (create new tags on first use).
    const endUseNames = [
      ...new Set(
        [
          ...[...register.values()].map((r) => r.endUse),
          ...endUseUpdates.values(),
        ].filter(Boolean) as string[],
      ),
    ];
    const endUseIds = new Map<string, string>();
    for (const name of endUseNames) {
      let endUse = await this.prisma.energyEndUse.findFirst({
        where: { name: { equals: name, mode: 'insensitive' } },
        select: { id: true },
      });
      if (!endUse)
        endUse = await this.prisma.energyEndUse.create({
          data: {
            seqNo: await getNextSeqNo(this.prisma, 'energyEndUse'),
            name,
            unit: 'kW',
            description: 'Created by live ingestion',
          },
          select: { id: true },
        });
      endUseIds.set(name.toLowerCase(), endUse.id);
    }

    // New item/parameter pairs become mapped parameters automatically.
    for (const { item, parameterId, endUse } of register.values()) {
      const created = await (this.prisma as any).assetParameter.upsert({
        where:
          item.kind === 'DEVICE'
            ? { deviceId_parameterId: { deviceId: item.id, parameterId } }
            : {
                equipmentId_parameterId: { equipmentId: item.id, parameterId },
              },
        create: {
          entityType: item.kind,
          deviceId: item.kind === 'DEVICE' ? item.id : null,
          equipmentId: item.kind === 'EQUIPMENT' ? item.id : null,
          parameterId,
          endUseId: endUse
            ? (endUseIds.get(endUse.toLowerCase()) ?? null)
            : null,
        },
        update: {},
        select: { id: true, endUseId: true },
      });
      const scopeKey = `${item.id}|${parameterId}`;
      scope.mappings.set(scopeKey, created);
    }
    for (const [mappingId, name] of endUseUpdates) {
      await (this.prisma as any).assetParameter.update({
        where: { id: mappingId },
        data: { endUseId: endUseIds.get(name.toLowerCase()) ?? null },
      });
    }

    let inserted = 0;
    for (let i = 0; i < rows.length; i += 5000) {
      const chunk = rows.slice(i, i + 5000);
      const result = await this.prisma.liveData.createMany({
        data: chunk,
        skipDuplicates: true,
      });
      inserted += result.count;
    }
    await this.latestValues.upsert(rows);

    await (this.prisma as any).ingestionKey.update({
      where: { id: key.id },
      data: {
        lastUsedAt: new Date(),
        lastIp: ip ?? null,
        totalReadings: { increment: inserted },
      },
    });

    return {
      received: dto.readings.length,
      accepted: rows.length,
      inserted,
      duplicates: rows.length - inserted,
      rejected: errors.length,
      newParameterMappings: register.size,
      errors: errors.slice(0, 50),
    };
  }
}
