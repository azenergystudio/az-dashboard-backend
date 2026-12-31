import { createDefaultSensors } from '../common/utils/asset-extras.util';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PermissionsList as P } from '../auth/constants/permissions';
import { TenancyService, isSuperAdmin } from '../tenancy/tenancy.service';
import {
  CATALOG_COLUMNS,
  CATALOG_SCOPES,
  COLUMNS,
  CatalogScope,
  IMPORT_LEVELS,
  ImportLevel,
  ImportScope,
  ROOM_CHILD_LEVELS,
  SCOPE_TARGET,
  normalizeCatalogRow,
  normalizeRow,
} from './import-columns';
import { ImportRequestDto } from './dto/import-request.dto';
import { LINK_SOURCE_METERS_SQL } from '../readings/reading-tables';
import { canonicalParameterName } from '../common/utils/parameter-name.util';
import { canImport, PermissionsList as PL } from '../auth/constants/permissions';

type Db = any; // PrismaService or an interactive-transaction client
type Action = 'create' | 'existing';
type FieldError = { field: string; message: string };

type Ref = { key: string; id?: string; action: Action; label: string };

type RowPlan = {
  index: number;
  levels: Partial<Record<ImportLevel, { action: Action; label: string }>>;
  /** Existing floor / room this row goes into (for clash choices). */
  existing?: { floor?: { id: string; label: string; building: string }; room?: { id: string; label: string; floor: string } };
  errors: FieldError[];
  warnings: string[];
};

type Planned = {
  orgs: { ref: Ref; data: Record<string, any> }[];
  buildings: { ref: Ref; parent: Ref; data: Record<string, any> }[];
  floors: { ref: Ref; parent: Ref; data: Record<string, any> }[];
  rooms: {
    ref: Ref;
    parent: Ref;
    buildingKey: string;
    data: Record<string, any>;
  }[];
  devices: {
    ref: Ref;
    parent: Ref;
    type: Ref;
    buildingKey: string;
    connected: string[];
    data: Record<string, any>;
  }[];
  equipment: {
    ref: Ref;
    parent: Ref;
    type: Ref;
    buildingKey: string;
    connected: string[];
    data: Record<string, any>;
  }[];
  sensors: { ref: Ref; parent: Ref; data: Record<string, any> }[];
  lighting: { ref: Ref; parent: Ref; lightingId: string; quantity: number; tag?: string; name?: string }[];
  deviceTypes: Ref[];
  equipmentTypes: Ref[];
  /** Parent meter / attached meters by tag, for new and existing items. */
  links: {
    kind: 'device-parent' | 'equipment-meters';
    building: Ref;
    item: Ref;
    tags: string[];
    rowIndex: number;
  }[];
  /** Existing items found in another room of the building: move them. */
  moves: { kind: 'device' | 'equipment'; id: string; room: Ref }[];
  /** equipment_category per equipment (HVAC / OTHER), new and existing. */
  categories?: { ref: Ref; category: 'HVAC' | 'OTHER' }[];
  /** Fill empty area fields of existing buildings / rooms. */
  fills: {
    model: 'building' | 'room';
    ref: Ref;
    data: Record<string, number>;
  }[];
};

const CREATE_PERMISSION: Record<ImportLevel, string | null> = {
  organization: null, // super admin only
  building: P.BUILDINGS_CREATE,
  floor: P.FLOORS_CREATE,
  room: P.ROOMS_CREATE,
  device: P.DEVICES_CREATE,
  equipment: P.EQUIPMENTS_CREATE,
  sensor: P.SENSORS_CREATE,
  lighting: P.LIGHTING_INSTALLATIONS_CREATE,
};

const CATALOG_PERMISSION: Record<CatalogScope, string> = {
  'device-types': P.DEVICE_TYPES_CREATE,
  'equipment-types': P.EQUIPMENT_TYPES_CREATE,
  parameters: P.PARAMETERS_CREATE,
  lighting: P.LIGHTING_CREATE,
};

const LEVEL_KEY_FIELD: Record<ImportLevel, string> = {
  organization: 'organization_name',
  building: 'building_name',
  floor: 'floor_number',
  room: 'room_number',
  device: 'device_tag',
  equipment: 'equipment_tag',
  sensor: 'sensor_tag',
  lighting: 'lighting_tag',
};

const LEVEL_LABEL: Record<ImportLevel, string> = {
  organization: 'organizations',
  building: 'buildings',
  floor: 'floors',
  room: 'rooms',
  device: 'devices',
  equipment: 'equipment',
  sensor: 'sensors',
  lighting: 'lighting installations',
};

const lower = (value: string) => value.trim().toLowerCase();

/**
 * Structure import (organization → building → floor → room → device/equipment).
 *
 * `preview()` and `commit()` run the same planner, so what the user confirmed
 * in the preview table is exactly what gets written. Existing records are
 * matched (by name / number / tag) and reused, never overwritten.
 */
@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly authorization: AuthorizationService,
  ) {}

  /** Column reference for the UI and downloadable templates. */
  columns() {
    return Object.entries(COLUMNS).map(([name, { level }]) => ({
      name,
      level,
    }));
  }

  async preview(dto: ImportRequestDto, user: AuthenticatedUser) {
    if ((CATALOG_SCOPES as readonly string[]).includes(dto.scope)) {
      return this.catalog(this.prisma, dto, user, false);
    }
    const { rows, planned } = await this.plan(this.prisma, dto, user);
    return this.summarize(rows, planned);
  }

  async commit(dto: ImportRequestDto, user: AuthenticatedUser) {
    return this.prisma.$transaction(
      async (tx) => {
        // Serialise imports so seqNo allocation cannot collide.
        await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(772020)) l`;

        if ((CATALOG_SCOPES as readonly string[]).includes(dto.scope)) {
          return this.catalog(tx, dto, user, true);
        }

        // Clash choices (floors / rooms that already exist): leave out the file's rows
        // for those kept as they are, delete those to be replaced, then plan again.
        const choices = Object.entries(dto.conflicts ?? {}).filter(([, v]) => v === 'keep' || v === 'replace');
        if (choices.length && dto.scope === 'hierarchy') {
          const first = await this.plan(tx, dto, user);
          const keep = new Set(choices.filter(([, v]) => v === 'keep').map(([k]) => k));
          const replace = choices.filter(([, v]) => v === 'replace').map(([k]) => k);
          const drop = new Set(
            first.rows
              .filter((r) => (r.existing?.floor && keep.has(`floor:${r.existing.floor.id}`)) || (r.existing?.room && keep.has(`room:${r.existing.room.id}`)))
              .map((r) => r.index),
          );
          // A room inside a floor that is replaced goes with it.
          const replacedFloors = new Set(replace.filter((k) => k.startsWith('floor:')).map((k) => k.slice(6)));
          for (const key of replace) {
            const [level, id] = key.split(':') as ['floor' | 'room', string];
            if (level === 'room' && first.rows.some((r) => r.existing?.room?.id === id && r.existing.floor && replacedFloors.has(r.existing.floor.id))) continue;
            await this.purge(tx, level, id);
          }
          dto = { ...dto, rows: dto.rows.filter((_, i) => !drop.has(i)) };
        }

        const { rows, planned } = await this.plan(tx, dto, user);
        const summary = this.summarize(rows, planned);
        if (!summary.valid) {
          throw new BadRequestException({
            message: 'The import has errors. Fix them and preview again.',
            ...summary,
          });
        }

        await this.write(tx, planned);
        return {
          ...summary,
          committed: true,
          newBuildingIds: planned.buildings.map((b) => b.ref.id).filter(Boolean) as string[],
        };
      },
      { timeout: 300_000, maxWait: 20_000 },
    ).then(async (result: any) => {
      // New buildings get their MISC room and default sensors (after the import's own seqNos).
      for (const id of result?.newBuildingIds ?? []) await createDefaultSensors(this.prisma, id);
      if (result) delete result.newBuildingIds;
      return result;
    });
  }

  // ===================================================================== plan

  /**
   * Fills what a row leaves out from what already exists in the building, so a
   * file needs only one identifier per thing:
   *   floor   name ↔ number
   *   room    name → number (and its floor)
   *   device / equipment / sensor   name → tag; tag or name → its room and floor
   *   lighting  catalog type by name; an installation by its own tag → its room
   */
  private async fillFromExisting(db: Db, row: Record<string, string>, contextBuildingId: string | null, orgId: string | null, notes: string[]) {
    const ci = (v: string) => ({ equals: v.trim(), mode: 'insensitive' as const });
    let buildingId = contextBuildingId;
    if (row.building_name) {
      const b = await db.building.findFirst({ where: { name: ci(row.building_name), ...(orgId ? { organizationId: orgId } : {}) }, select: { id: true } });
      buildingId = b?.id ?? null;
    }
    if (!buildingId) return;
    const setLoc = (room: { roomNumber: string; name: string; floor: { floorNumber: number; name: string } }) => {
      if (!row.room_number) row.room_number = room.roomNumber;
      if (!row.room_name) row.room_name = room.name;
      if (!row.floor_number) row.floor_number = String(room.floor.floorNumber);
      if (!row.floor_name) row.floor_name = room.floor.name;
    };
    const roomSelect = { roomNumber: true, name: true, floor: { select: { floorNumber: true, name: true } } } as const;

    if (!row.floor_number && row.floor_name) {
      const f = await db.floor.findFirst({ where: { buildingId, name: ci(row.floor_name) }, select: { floorNumber: true } });
      if (f) row.floor_number = String(f.floorNumber);
    } else if (row.floor_number && !row.floor_name && Number.isInteger(Number(row.floor_number))) {
      const f = await db.floor.findFirst({ where: { buildingId, floorNumber: Number(row.floor_number) }, select: { name: true } });
      if (f) row.floor_name = f.name;
    }
    if (!row.room_number && row.room_name) {
      const floorFilter = row.floor_number && Number.isInteger(Number(row.floor_number)) ? { floorNumber: Number(row.floor_number) } : {};
      const r = await db.room.findFirst({ where: { name: ci(row.room_name), floor: { buildingId, ...floorFilter } }, select: roomSelect });
      if (r) setLoc(r);
    } else if (row.room_number && !row.floor_number && !row.floor_name) {
      const r = await db.room.findFirst({ where: { roomNumber: ci(row.room_number), floor: { buildingId } }, select: roomSelect });
      if (r) setLoc(r);
    }

    for (const prefix of ['device', 'equipment', 'sensor'] as const) {
      const tag = row[`${prefix}_tag`];
      const name = row[`${prefix}_name`];
      if (!tag && !name) continue;
      const model: any = prefix === 'device' ? db.device : prefix === 'equipment' ? db.equipment : db.sensor;
      const found = await model.findFirst({
        where: { ...(tag ? { tag: ci(tag) } : { name: ci(name) }), room: { floor: { buildingId } } },
        select: { tag: true, name: true, room: { select: roomSelect } },
      });
      if (!found) continue;
      if (!tag) {
        row[`${prefix}_tag`] = found.tag;
        notes.push(`${prefix[0].toUpperCase()}${prefix.slice(1)} "${name}" found by name (tag ${found.tag}).`);
      }
      if (!row.room_number) setLoc(found.room);
    }

    // Lighting: catalog type by its name; an existing installation by its own tag.
    if (!row.lighting_tag && row.lighting_name) {
      const l = await db.lighting.findFirst({ where: { name: ci(row.lighting_name) }, select: { tag: true } });
      if (l) row.lighting_tag = l.tag;
    }
    if (row.lighting_install_tag && (!row.lighting_tag || !row.room_number)) {
      const rows = await (db as any).$queryRaw`
        SELECT l."tag" AS "type", r."roomNumber", r."name" AS "roomName", f."floorNumber", f."name" AS "floorName"
        FROM "LightingInstallation" li JOIN "Lighting" l ON l."id" = li."lightingId" JOIN "Room" r ON r."id" = li."roomId" JOIN "Floor" f ON f."id" = r."floorId"
        WHERE f."buildingId" = ${buildingId} AND lower(li."tag") = lower(${row.lighting_install_tag}) LIMIT 1` as any[];
      if (rows[0]) {
        if (!row.lighting_tag) row.lighting_tag = rows[0].type;
        setLoc({ roomNumber: rows[0].roomNumber, name: rows[0].roomName, floor: { floorNumber: rows[0].floorNumber, name: rows[0].floorName } });
      }
    }
  }

  private async plan(db: Db, dto: ImportRequestDto, user: AuthenticatedUser) {
    if (!dto.rows?.length)
      throw new BadRequestException('The file has no data rows.');
    if (dto.rows.length > 20_000)
      throw new BadRequestException('Import at most 20,000 rows at a time.');

    const scope = dto.scope as ImportScope;
    const target = SCOPE_TARGET[scope];
    const superAdmin = isSuperAdmin(user);
    const permissions = superAdmin
      ? null
      : await this.authorization.getPermissions(user.id, user.roleId);

    if (!superAdmin && !canImport(permissions!, PL.BULK_IMPORT_EXECUTE, PL.SMART_IMPORT_EXECUTE)) {
      throw new ForbiddenException(
        'You do not have permission to import data.',
      );
    }
    if (scope === 'organizations' && !superAdmin) {
      throw new ForbiddenException(
        'Only a super admin can import organizations.',
      );
    }

    const canCreate = (level: ImportLevel) =>
      scope === 'hierarchy' || level === target;
    const maxIndex = target
      ? IMPORT_LEVELS.indexOf(target)
      : IMPORT_LEVELS.length - 1;
    const allowed = (level: ImportLevel) =>
      ROOM_CHILD_LEVELS.includes(level)
        ? scope === 'hierarchy' || target === level
        : IMPORT_LEVELS.indexOf(level) <=
          Math.min(maxIndex, IMPORT_LEVELS.indexOf('room'));
    const hasPermission = (level: ImportLevel) =>
      superAdmin ||
      (CREATE_PERMISSION[level]
        ? permissions!.has(CREATE_PERMISSION[level]!)
        : false);

    const planned: Planned = {
      orgs: [],
      buildings: [],
      floors: [],
      rooms: [],
      devices: [],
      equipment: [],
      sensors: [],
      lighting: [],
      deviceTypes: [],
      equipmentTypes: [],
      links: [],
      moves: [],
      fills: [],
    };
    // Device tags per building key (in this file), for parent / attached meters.
    const deviceTagsByBuilding = new Map<string, Set<string>>();
    const lightingCatalog = new Map<string, { id: string; tag: string }>(
      (
        await db.lighting.findMany({
          where: { isActive: true },
          select: { id: true, tag: true },
        })
      ).map((l: { id: string; tag: string }) => [lower(l.tag), l]),
    );
    const cache = new Map<string, Ref>();
    const roomNumbersByBuilding = new Map<string, Set<string>>();

    // Fixed context: an organization admin is always limited to their own organization.
    const contextOrgId = superAdmin
      ? this.tenancy.scopeOrganizationId(user, dto.organizationId)
      : user.organizationId!;
    const contextFloor = dto.floorId
      ? await this.tenancy.assertFloor(user, dto.floorId)
      : null;
    const contextBuildingId = dto.buildingId ?? contextFloor?.buildingId;
    const contextBuilding = contextBuildingId
      ? await this.tenancy.assertBuilding(user, contextBuildingId)
      : null;
    const buildingRefs = new Map<string, Ref>();

    const rows: RowPlan[] = [];

    for (let index = 0; index < dto.rows.length; index++) {
      const row = normalizeRow(dto.rows[index]);
      const plan: RowPlan = { index, levels: {}, errors: [], warnings: [] };
      // Only one identifier is needed for what already exists (tag or name, number or name).
      await this.fillFromExisting(db, row, contextBuilding?.id ?? null, contextOrgId ?? null, plan.warnings);
      rows.push(plan);
      const err = (field: string, message: string) =>
        plan.errors.push({ field, message });
      const has = (level: ImportLevel) =>
        allowed(level) &&
        Object.entries(COLUMNS).some(
          ([name, meta]) => meta.level === level && row[name],
        );

      const presentLevels = IMPORT_LEVELS.filter(has);
      if (!presentLevels.length && !contextBuilding && !contextFloor) {
        plan.warnings.push('Empty row skipped.');
        continue;
      }
      const deepest = presentLevels[presentLevels.length - 1];
      const deepestIndex = deepest ? IMPORT_LEVELS.indexOf(deepest) : -1;
      const needs = (level: ImportLevel) =>
        deepestIndex >= IMPORT_LEVELS.indexOf(level) ||
        (level === 'room' && ROOM_CHILD_LEVELS.some((child) => has(child)));

      // ------------------------------------------------------- organization
      let org: Ref | null = null;
      if (!superAdmin) {
        if (row.organization_name)
          plan.warnings.push(
            'Organization column ignored: data is imported into your organization.',
          );
        org = {
          key: `org:${contextOrgId}`,
          id: contextOrgId,
          action: 'existing',
          label: 'Your organization',
        };
      } else if (row.organization_name && allowed('organization')) {
        org = await this.resolve(
          cache,
          `org:${lower(row.organization_name)}`,
          async () => {
            const found = await db.organization.findFirst({
              where: {
                name: { equals: row.organization_name, mode: 'insensitive' },
              },
              select: { id: true, name: true },
            });
            if (found)
              return {
                id: found.id,
                action: 'existing' as Action,
                label: found.name,
              };
            if (!canCreate('organization')) {
              err(
                'organization_name',
                `Organization "${row.organization_name}" does not exist.`,
              );
              return null;
            }
            const ref = {
              action: 'create' as Action,
              label: row.organization_name,
            };
            return ref;
          },
          (ref) =>
            planned.orgs.push({
              ref,
              data: {
                name: row.organization_name,
                email: row.organization_email || null,
                phone: row.organization_phone || null,
                address: row.organization_address || null,
              },
            }),
        );
      } else if (contextOrgId) {
        org = {
          key: `org:${contextOrgId}`,
          id: contextOrgId,
          action: 'existing',
          label: 'Selected organization',
        };
      } else if (contextBuilding) {
        org = {
          key: `org:${contextBuilding.organizationId}`,
          id: contextBuilding.organizationId,
          action: 'existing',
          label: 'Selected organization',
        };
      }
      if (org)
        plan.levels.organization = { action: org.action, label: org.label };
      if (!org && (needs('building') || has('organization'))) {
        err(
          'organization_name',
          'Organization is required (add an organization_name column or select an organization).',
        );
      }

      // ----------------------------------------------------------- building
      let building: Ref | null = null;
      if (needs('building') && org) {
        if (row.building_name) {
          building = await this.resolve(
            cache,
            `${org.key}/b:${lower(row.building_name)}`,
            async () => {
              if (org!.id) {
                const found = await db.building.findFirst({
                  where: {
                    organizationId: org!.id,
                    name: { equals: row.building_name, mode: 'insensitive' },
                  },
                  select: { id: true, name: true },
                });
                if (found)
                  return {
                    id: found.id,
                    action: 'existing' as Action,
                    label: found.name,
                  };
              }
              if (!canCreate('building')) {
                err(
                  'building_name',
                  `Building "${row.building_name}" does not exist in this organization.`,
                );
                return null;
              }
              if (!hasPermission('building')) {
                err(
                  'building_name',
                  'You do not have permission to create buildings.',
                );
                return null;
              }
              return { action: 'create' as Action, label: row.building_name };
            },
            (ref) => {
              const data: Record<string, any> = { name: row.building_name };
              this.number(row, 'gross_floor_area', data, 'grossFloorArea', err);
              this.number(row, 'net_floor_area', data, 'netFloorArea', err);
              this.number(row, 'tenant_area', data, 'tenantArea', err);
              this.number(row, 'landlord_area', data, 'landlordArea', err);
              this.number(row, 'latitude', data, 'latitude', err);
              this.number(row, 'longitude', data, 'longitude', err);
              if (row.building_type) data.buildingType = row.building_type;
              if (row.building_description)
                data.description = row.building_description;
              if (row.timezone) data.timezone = row.timezone;
              planned.buildings.push({ ref, parent: org!, data });
            },
          );
        } else if (contextBuilding) {
          building = {
            key: `${org.key}/b:${contextBuilding.id}`,
            id: contextBuilding.id,
            action: 'existing',
            label: 'Selected building',
          };
        } else {
          err('building_name', 'Building name is required.');
        }
      }
      if (building) {
        plan.levels.building = {
          action: building.action,
          label: building.label,
        };
        buildingRefs.set(building.key, building);
        const areas: Record<string, any> = {};
        this.number(row, 'tenant_area', areas, 'tenantArea', err);
        this.number(row, 'landlord_area', areas, 'landlordArea', err);
        if (Object.keys(areas).length && building.action === 'existing')
          planned.fills.push({ model: 'building', ref: building, data: areas });
      }

      // -------------------------------------------------------------- floor
      let floor: Ref | null = null;
      if (needs('floor') && building) {
        const numberText = row.floor_number;
        const floorNumber =
          numberText !== undefined && numberText !== ''
            ? Number(numberText)
            : NaN;
        if (numberText && !Number.isInteger(floorNumber))
          err(
            'floor_number',
            'Floor number must be a whole number (e.g. 0 for ground floor).',
          );

        if (Number.isInteger(floorNumber) || row.floor_name) {
          const key = Number.isInteger(floorNumber)
            ? `#${floorNumber}`
            : `n:${lower(row.floor_name)}`;
          floor = await this.resolve(
            cache,
            `${building.key}/f:${key}`,
            async () => {
              if (building!.id) {
                const found = await db.floor.findFirst({
                  where: {
                    buildingId: building!.id,
                    ...(Number.isInteger(floorNumber)
                      ? { floorNumber }
                      : {
                          name: { equals: row.floor_name, mode: 'insensitive' },
                        }),
                  },
                  select: { id: true, name: true },
                });
                if (found)
                  return {
                    id: found.id,
                    action: 'existing' as Action,
                    label: found.name,
                  };
              }
              if (!canCreate('floor')) {
                err(
                  Number.isInteger(floorNumber) ? 'floor_number' : 'floor_name',
                  'Floor does not exist in this building.',
                );
                return null;
              }
              if (!hasPermission('floor')) {
                err(
                  'floor_number',
                  'You do not have permission to create floors.',
                );
                return null;
              }
              if (!Number.isInteger(floorNumber)) {
                err(
                  'floor_number',
                  'Floor number is required to create a floor.',
                );
                return null;
              }
              if (!row.floor_name) {
                err('floor_name', 'Floor name is required to create a floor.');
                return null;
              }
              return { action: 'create' as Action, label: row.floor_name };
            },
            (ref) => {
              const data: Record<string, any> = {
                name: row.floor_name,
                floorNumber,
              };
              this.number(row, 'floor_area', data, 'grossFloorArea', err);
              planned.floors.push({ ref, parent: building!, data });
            },
          );
        } else if (contextFloor && contextFloor.buildingId === building.id) {
          floor = {
            key: `${building.key}/f:${contextFloor.id}`,
            id: contextFloor.id,
            action: 'existing',
            label: 'Selected floor',
          };
        } else {
          err('floor_number', 'Floor number is required.');
          if (!row.floor_name) err('floor_name', 'Floor name is required.');
        }
      }
      if (floor)
        plan.levels.floor = { action: floor.action, label: floor.label };
        if (floor && floor.action === 'existing' && floor.id) plan.existing = { ...plan.existing, floor: { id: floor.id, label: floor.label, building: plan.levels.building?.label ?? '' } };

      // --------------------------------------------------------------- room
      let room: Ref | null = null;
      if (needs('room') && floor) {
        if (row.room_number) {
          room = await this.resolve(
            cache,
            `${floor.key}/r:${lower(row.room_number)}`,
            async () => {
              if (floor!.id) {
                const found = await db.room.findFirst({
                  where: {
                    floorId: floor!.id,
                    roomNumber: {
                      equals: row.room_number,
                      mode: 'insensitive',
                    },
                  },
                  select: { id: true, name: true, roomNumber: true },
                });
                if (found)
                  return {
                    id: found.id,
                    action: 'existing' as Action,
                    label: `${found.roomNumber} · ${found.name}`,
                  };
              }
              if (!canCreate('room')) {
                err(
                  'room_number',
                  `Room "${row.room_number}" does not exist on this floor.`,
                );
                return null;
              }
              if (!hasPermission('room')) {
                err(
                  'room_number',
                  'You do not have permission to create rooms.',
                );
                return null;
              }
              if (!row.room_name) {
                err('room_name', 'Room name is required to create a room.');
                return null;
              }
              return {
                action: 'create' as Action,
                label: `${row.room_number} · ${row.room_name}`,
              };
            },
            (ref) => {
              planned.rooms.push({
                ref,
                parent: floor!,
                buildingKey: building!.key,
                data: {
                  roomNumber: row.room_number,
                  name: row.room_name,
                  ...(row.room_area && Number.isFinite(Number(row.room_area))
                    ? { area: Number(row.room_area) }
                    : {}),
                },
              });
            },
          );
          if (room) {
            const set =
              roomNumbersByBuilding.get(building!.key) ?? new Set<string>();
            set.add(lower(row.room_number));
            roomNumbersByBuilding.set(building!.key, set);
          }
        } else {
          err('room_number', 'Room number is required.');
          if (!row.room_name) err('room_name', 'Room name is required.');
        }
      }
      if (room) {
        plan.levels.room = { action: room.action, label: room.label };
        if (room.action === 'existing' && room.id) plan.existing = { ...plan.existing, room: { id: room.id, label: room.label, floor: plan.levels.floor?.label ?? '' } };
        if (row.room_area) {
          const area: Record<string, any> = {};
          this.number(row, 'room_area', area, 'area', err);
          if (area.area !== undefined && room.action === 'existing')
            planned.fills.push({ model: 'room', ref: room, data: area });
        }
      }

      // ------------------------------------------------- device / equipment
      for (const level of ['device', 'equipment'] as const) {
        if (!has(level) || !room) continue;
        const prefix = level === 'device' ? 'device' : 'equipment';
        const tag = row[`${prefix}_tag`];
        const typeName = row[`${prefix}_type`];
        if (!tag) {
          err(
            `${prefix}_tag`,
            `${level === 'device' ? 'Device' : 'Equipment'} tag is required.`,
          );
          continue;
        }

        const item = await this.resolve(
          cache,
          `${room.key}/${level}:${lower(tag)}`,
          async () => {
            if (room!.id) {
              const model = level === 'device' ? db.device : db.equipment;
              const found = await model.findFirst({
                where: {
                  roomId: room!.id,
                  tag: { equals: tag, mode: 'insensitive' },
                },
                select: { id: true, tag: true },
              });
              if (found)
                return {
                  id: found.id,
                  action: 'existing' as Action,
                  label: found.tag,
                };
            }
            // Same tag elsewhere in the building: reuse it and move it to this room.
            if (building!.id) {
              const model = level === 'device' ? db.device : db.equipment;
              const elsewhere = await model.findFirst({
                where: {
                  tag: { equals: tag, mode: 'insensitive' },
                  room: { floor: { buildingId: building!.id } },
                },
                select: {
                  id: true,
                  tag: true,
                  room: { select: { roomNumber: true } },
                },
              });
              if (elsewhere) {
                plan.warnings.push(
                  `${elsewhere.tag} is in room ${elsewhere.room.roomNumber}; it will be moved to ${row.room_number}.`,
                );
                planned.moves.push({
                  kind: level,
                  id: elsewhere.id,
                  room: room!,
                });
                return {
                  id: elsewhere.id,
                  action: 'existing' as Action,
                  label: `${elsewhere.tag} (moved)`,
                };
              }
            }
            if (!canCreate(level)) {
              err(`${prefix}_tag`, `${tag} does not exist in this room.`);
              return null;
            }
            if (!hasPermission(level)) {
              err(
                `${prefix}_tag`,
                `You do not have permission to create ${LEVEL_LABEL[level]}.`,
              );
              return null;
            }
            if (!typeName) {
              err(
                `${prefix}_type`,
                `${level === 'device' ? 'Device' : 'Equipment'} type is required.`,
              );
              return null;
            }
            return { action: 'create' as Action, label: tag };
          },
          () => undefined,
        );

        if (!item) continue;
        plan.levels[level] = { action: item.action, label: item.label };
        if (level === 'equipment' && row.equipment_category) {
          const c = lower(row.equipment_category).replace(/[^a-z]/g, '');
          const category = c.startsWith('other') || c === 'plug' || c === 'plugload' || c === 'plugloads' ? 'OTHER' : c.startsWith('hvac') || c === '' ? 'HVAC' : null;
          if (!category) err('equipment_category', 'Use "HVAC" or "Other".');
          else (planned.categories ??= []).push({ ref: item as Ref, category });
        }
        if (level === 'device') {
          const set =
            deviceTagsByBuilding.get(building!.key) ?? new Set<string>();
          set.add(lower(tag));
          deviceTagsByBuilding.set(building!.key, set);
        }
        const linkColumn =
          level === 'device' ? 'device_parent_tag' : 'equipment_meters';
        const linkTags = (row[linkColumn] ?? '')
          .split(/[;|]/)
          .map((value) => value.trim())
          .filter(Boolean);
        if (linkTags.length)
          planned.links.push({
            kind: level === 'device' ? 'device-parent' : 'equipment-meters',
            building: building!,
            item,
            tags: level === 'device' ? linkTags.slice(0, 1) : linkTags,
            rowIndex: index,
          });
        if (
          item.action !== 'create' ||
          planned[level === 'device' ? 'devices' : 'equipment'].some(
            (p) => p.ref === item,
          )
        )
          continue;

        // Type: existing by name, or created on the fly (needs the type-create permission).
        const typeRef = await this.resolve(
          cache,
          `${level}-type:${lower(typeName)}`,
          async () => {
            const model = level === 'device' ? db.deviceType : db.equipmentType;
            const found = await model.findFirst({
              where: { name: { equals: typeName, mode: 'insensitive' } },
              select: { id: true, name: true },
            });
            if (found)
              return {
                id: found.id,
                action: 'existing' as Action,
                label: found.name,
              };
            const typePermission =
              level === 'device'
                ? P.DEVICE_TYPES_CREATE
                : P.EQUIPMENT_TYPES_CREATE;
            if (!superAdmin && !permissions!.has(typePermission)) {
              err(`${prefix}_type`, `Unknown ${level} type "${typeName}".`);
              return null;
            }
            return { action: 'create' as Action, label: typeName };
          },
          (ref) =>
            (level === 'device'
              ? planned.deviceTypes
              : planned.equipmentTypes
            ).push(ref),
        );
        if (!typeRef) continue;

        const connected = (row[`${prefix}_connected_rooms`] ?? '')
          .split(/[;|]/)
          .map((value) => value.trim())
          .filter(Boolean);

        const data: Record<string, any> = {
          tag,
          name: row[`${prefix}_name`] || null,
        };
        if (row[`${prefix}_manufacturer`])
          data.manufacturer = row[`${prefix}_manufacturer`];
        if (row[`${prefix}_model`]) data.model = row[`${prefix}_model`];
        if (row[`${prefix}_serial_number`])
          data.serialNumber = row[`${prefix}_serial_number`];
        if (level === 'device') {
          if (row.device_protocol) data.protocol = row.device_protocol;
          if (row.device_ip_address) data.ipAddress = row.device_ip_address;
        }

        const entry = {
          ref: item,
          parent: room,
          type: typeRef,
          buildingKey: building!.key,
          connected,
          data,
          rowIndex: index,
        };
        if (level === 'device') planned.devices.push(entry);
        else planned.equipment.push(entry);
      }
      // ------------------------------------------------------------ sensor
      if (has('sensor') && room) {
        const tag = row.sensor_tag;
        const missing = [
          'sensor_tag',
          'sensor_name',
          'sensor_type',
          'sensor_unit',
        ].filter((f) => !row[f]);
        if (!tag) {
          err('sensor_tag', 'Sensor tag is required.');
        } else {
          const item = await this.resolve(
            cache,
            `${room.key}/sensor:${lower(tag)}`,
            async () => {
              if (room!.id) {
                const found = await db.sensor.findFirst({
                  where: {
                    roomId: room!.id,
                    tag: { equals: tag, mode: 'insensitive' },
                  },
                  select: { id: true, tag: true },
                });
                if (found)
                  return {
                    id: found.id,
                    action: 'existing' as Action,
                    label: found.tag,
                  };
              }
              if (!canCreate('sensor')) {
                err('sensor_tag', `${tag} does not exist in this room.`);
                return null;
              }
              if (!hasPermission('sensor')) {
                err(
                  'sensor_tag',
                  'You do not have permission to create sensors.',
                );
                return null;
              }
              if (missing.length) {
                missing.forEach((f) =>
                  err(f, `${f.replace('sensor_', 'Sensor ')} is required.`),
                );
                return null;
              }
              return { action: 'create' as Action, label: tag };
            },
            (ref) =>
              planned.sensors.push({
                ref,
                parent: room!,
                data: {
                  tag,
                  name: row.sensor_name,
                  type: row.sensor_type,
                  unit: row.sensor_unit,
                },
              }),
          );
          if (item)
            plan.levels.sensor = { action: item.action, label: item.label };
        }
      }

      // ------------------------------------------------- lighting installation
      if (has('lighting') && room) {
        const tag = row.lighting_tag;
        const quantity = Number(row.lighting_quantity || '1');
        const fitting = tag ? lightingCatalog.get(lower(tag)) : undefined;
        if (!tag)
          err(
            'lighting_tag',
            'Lighting tag (from the Lighting catalog) is required.',
          );
        else if (!fitting)
          err('lighting_tag', `"${tag}" is not in the Lighting catalog.`);
        else if (!Number.isInteger(quantity) || quantity < 1)
          err(
            'lighting_quantity',
            'Quantity must be a whole number of 1 or more.',
          );
        else {
          const item = await this.resolve(
            cache,
            `${room.key}/lighting:${lower(tag)}`,
            async () => {
              if (room!.id) {
                const found = await db.lightingInstallation.findFirst({
                  where: { roomId: room!.id, lightingId: fitting.id },
                  select: { id: true },
                });
                if (found)
                  return {
                    id: found.id,
                    action: 'existing' as Action,
                    label: `${fitting.tag} × ${quantity}`,
                  };
              }
              if (!canCreate('lighting')) {
                err('lighting_tag', `${tag} is not installed in this room.`);
                return null;
              }
              if (!hasPermission('lighting')) {
                err(
                  'lighting_tag',
                  'You do not have permission to create lighting installations.',
                );
                return null;
              }
              return {
                action: 'create' as Action,
                label: `${fitting.tag} × ${quantity}`,
              };
            },
            (ref) =>
              planned.lighting.push({
                ref,
                parent: room!,
                lightingId: fitting.id,
                quantity,
                tag: row.lighting_install_tag || undefined,
                name: row.lighting_install_name || undefined,
              }),
          );
          if (item)
            plan.levels.lighting = { action: item.action, label: item.label };
        }
      }
    }

    // Connected rooms must exist in the same building (in this file or already in the database).
    for (const list of [planned.devices, planned.equipment] as const) {
      for (const entry of list as any[]) {
        if (!entry.connected.length) continue;
        const known =
          roomNumbersByBuilding.get(entry.buildingKey) ?? new Set<string>();
        const buildingId = buildingRefs.get(entry.buildingKey)?.id;
        for (const number of entry.connected) {
          if (known.has(lower(number))) continue;
          const exists = buildingId
            ? await db.room.findFirst({
                where: {
                  roomNumber: { equals: number, mode: 'insensitive' },
                  floor: { buildingId },
                },
                select: { id: true },
              })
            : null;
          if (!exists) {
            const field =
              list === planned.devices
                ? 'device_connected_rooms'
                : 'equipment_connected_rooms';
            rows[entry.rowIndex].errors.push({
              field,
              message: `Connected room "${number}" was not found in this building.`,
            });
          }
        }
      }
    }

    // Parent / attached meter tags must be devices of the same building.
    for (const link of planned.links) {
      const known =
        deviceTagsByBuilding.get(link.building.key) ?? new Set<string>();
      for (const tag of link.tags) {
        if (known.has(lower(tag))) continue;
        const exists = link.building.id
          ? await db.device.findFirst({
              where: {
                tag: { equals: tag, mode: 'insensitive' },
                room: { floor: { buildingId: link.building.id } },
              },
              select: { id: true },
            })
          : null;
        if (!exists)
          rows[link.rowIndex].errors.push({
            field:
              link.kind === 'device-parent'
                ? 'device_parent_tag'
                : 'equipment_meters',
            message: `Meter "${tag}" was not found in this building.`,
          });
      }
    }

    return { rows, planned };
  }

  private async resolve(
    cache: Map<string, Ref>,
    key: string,
    lookup: () => Promise<{
      id?: string;
      action: Action;
      label: string;
    } | null>,
    onCreate: (ref: Ref) => void,
  ): Promise<Ref | null> {
    if (cache.has(key)) return cache.get(key)!;
    const result = await lookup();
    if (!result) return null;
    const ref: Ref = { key, ...result };
    cache.set(key, ref);
    if (ref.action === 'create') onCreate(ref);
    return ref;
  }

  private number(
    row: Record<string, string>,
    column: string,
    data: Record<string, any>,
    field: string,
    err: (field: string, message: string) => void,
  ) {
    if (!row[column]) return;
    const value = Number(row[column].replace(/,/g, ''));
    if (Number.isFinite(value)) data[field] = value;
    else err(column, `${column.replace(/_/g, ' ')} must be a number.`);
  }

  private summarize(rows: RowPlan[], planned: Planned) {
    const count = (list: { ref: Ref }[]) => list.length;
    const errors = rows.reduce((sum, row) => sum + row.errors.length, 0);
    return {
      valid: errors === 0,
      errorCount: errors,
      rowCount: rows.length,
      create: {
        organizations: count(planned.orgs),
        buildings: count(planned.buildings),
        floors: count(planned.floors),
        rooms: count(planned.rooms),
        devices: count(planned.devices),
        equipment: count(planned.equipment),
        sensors: count(planned.sensors),
        lightingInstallations: count(planned.lighting),
        deviceTypes: planned.deviceTypes.length,
        equipmentTypes: planned.equipmentTypes.length,
      },
      rows: rows.map((row) => ({
        index: row.index,
        levels: row.levels,
        errors: row.errors,
        warnings: row.warnings,
      })),
      clashes: this.clashes(rows),
    };
  }

  /**
   * Floors and rooms in the file that already exist. For each one the person picks:
   *   merge   – keep what exists and add what is new in the file (default)
   *   keep    – keep what exists; the file's rows for it are left out
   *   replace – delete what exists (with everything in it) and import the file's rows
   */
  private clashes(rows: RowPlan[]) {
    const out = new Map<string, { key: string; level: 'floor' | 'room'; id: string; label: string; parent: string; rows: number }>();
    for (const row of rows) {
      const f = row.existing?.floor;
      const r = row.existing?.room;
      if (f) {
        const key = `floor:${f.id}`;
        const e = out.get(key) ?? { key, level: 'floor' as const, id: f.id, label: f.label, parent: f.building, rows: 0 };
        e.rows++;
        out.set(key, e);
      }
      if (r) {
        const key = `room:${r.id}`;
        const e = out.get(key) ?? { key, level: 'room' as const, id: r.id, label: r.label, parent: r.floor, rows: 0 };
        e.rows++;
        out.set(key, e);
      }
    }
    return [...out.values()];
  }

  /** Deletes an existing floor or room and everything in it (items, their values, mappings). */
  private async purge(tx: Db, level: 'floor' | 'room', id: string) {
    const roomIds: string[] =
      level === 'room' ? [id] : (await tx.$queryRaw`SELECT "id" FROM "Room" WHERE "floorId" = ${id}`).map((r: { id: string }) => r.id);
    if (roomIds.length) {
      const ids = async (table: string) =>
        (await tx.$queryRawUnsafe(`SELECT "id" FROM "${table}" WHERE "roomId" = ANY($1::text[])`, roomIds)).map((r: { id: string }) => r.id) as string[];
      const devices = await ids('Device');
      const equipment = await ids('Equipment');
      const sensors = await ids('Sensor');
      const lights = await ids('LightingInstallation');
      const items = [...devices, ...equipment, ...sensors, ...lights];
      if (items.length) {
        // Values without a foreign key (sensors, lighting) and links between items.
        await tx.$executeRaw`DELETE FROM "PredictedData" WHERE "entityId" = ANY(${items}::text[])`;
        await tx.$executeRaw`DELETE FROM "LiveData" WHERE "entityId" = ANY(${items}::text[])`;
        await tx.$executeRaw`DELETE FROM "PredictedCategoryData" WHERE "entityId" = ANY(${items}::text[])`;
        await tx.$executeRaw`DELETE FROM "AssetAttachment" WHERE "aId" = ANY(${items}::text[]) OR "bId" = ANY(${items}::text[])`.catch(() => 0);
      }
      if (devices.length) await tx.$executeRaw`UPDATE "Device" SET "parentDeviceId" = NULL WHERE "parentDeviceId" = ANY(${devices}::text[])`;
      if (sensors.length) await tx.$executeRaw`DELETE FROM "SensorRoomMapping" WHERE "sensorId" = ANY(${sensors}::text[])`.catch(() => 0);
      if (lights.length) await tx.$executeRaw`DELETE FROM "LightingRoomMapping" WHERE "lightingInstallationId" = ANY(${lights}::text[])`.catch(() => 0);
      if (devices.length) await tx.$executeRaw`DELETE FROM "Device" WHERE "id" = ANY(${devices}::text[])`;
      if (equipment.length) await tx.$executeRaw`DELETE FROM "Equipment" WHERE "id" = ANY(${equipment}::text[])`;
      if (sensors.length) await tx.$executeRaw`DELETE FROM "Sensor" WHERE "id" = ANY(${sensors}::text[])`;
      if (lights.length) await tx.$executeRaw`DELETE FROM "LightingInstallation" WHERE "id" = ANY(${lights}::text[])`;
      await tx.$executeRaw`DELETE FROM "SensorRoomMapping" WHERE "roomId" = ANY(${roomIds}::text[])`.catch(() => 0);
      await tx.$executeRaw`DELETE FROM "LightingRoomMapping" WHERE "roomId" = ANY(${roomIds}::text[])`.catch(() => 0);
      await tx.$executeRaw`DELETE FROM "Room" WHERE "id" = ANY(${roomIds}::text[])`;
    }
    if (level === 'floor') await tx.$executeRaw`DELETE FROM "Floor" WHERE "id" = ${id}`;
  }

  // ================================================================= catalogs

  /** Device types, equipment types, parameters and light fittings (shared catalogs). */
  private async catalog(
    db: Db,
    dto: ImportRequestDto,
    user: AuthenticatedUser,
    commit: boolean,
  ) {
    const scope = dto.scope as CatalogScope;
    if (!dto.rows?.length)
      throw new BadRequestException('The file has no data rows.');
    if (!isSuperAdmin(user)) {
      const permissions = await this.authorization.getPermissions(
        user.id,
        user.roleId,
      );
      if (
        !canImport(permissions, PL.BULK_IMPORT_EXECUTE, PL.SMART_IMPORT_EXECUTE) ||
        !permissions.has(CATALOG_PERMISSION[scope])
      ) {
        throw new ForbiddenException(
          'You do not have permission to import into this catalog.',
        );
      }
    }

    const model = {
      'device-types': 'deviceType',
      'equipment-types': 'equipmentType',
      parameters: 'parameter',
      lighting: 'lighting',
    }[scope];
    const keyField = scope === 'lighting' ? 'tag' : 'name';
    const existing = new Set<string>(
      (await db[model].findMany({ select: { [keyField]: true } })).map(
        (r: Record<string, string>) => lower(r[keyField]),
      ),
    );
    const seen = new Set<string>();
    const toCreate: { index: number; data: Record<string, any> }[] = [];

    const rows = dto.rows.map((raw, index) => {
      const row = normalizeCatalogRow(scope, raw);
      if (scope === 'parameters' && row.name) row.name = canonicalParameterName(row.name);
      const errors: FieldError[] = [];
      for (const column of CATALOG_COLUMNS[scope]) {
        if (column.required && !row[column.key])
          errors.push({
            field: column.key,
            message: `${column.key} is required.`,
          });
      }
      const data: Record<string, any> = { ...row };
      if (scope === 'lighting' && row.wattage) {
        const watts = Number(row.wattage);
        if (!Number.isFinite(watts) || watts <= 0)
          errors.push({
            field: 'wattage',
            message: 'Wattage must be a positive number.',
          });
        else data.wattage = watts;
      }
      const key = row[keyField] ? lower(row[keyField]) : '';
      let action: Action | null = null;
      if (key && seen.has(key))
        errors.push({
          field: keyField,
          message: 'Duplicate of an earlier row.',
        });
      else if (key && existing.has(key)) action = 'existing';
      else if (!errors.length) action = 'create';
      if (key) seen.add(key);
      if (action === 'create') toCreate.push({ index, data });
      return {
        index,
        levels: action ? { [scope]: { action, label: row[keyField] } } : {},
        errors,
        warnings: [] as string[],
      };
    });

    const errorCount = rows.reduce((sum, r) => sum + r.errors.length, 0);
    const summary = {
      valid: errorCount === 0,
      errorCount,
      rowCount: rows.length,
      create: { [scope]: toCreate.length },
      rows,
    };
    if (!commit) return summary;
    if (errorCount)
      throw new BadRequestException({
        message: 'The import has errors. Fix them and preview again.',
        ...summary,
      });

    let seqNo =
      (
        await db[model].findFirst({
          orderBy: { seqNo: 'desc' },
          select: { seqNo: true },
        })
      )?.seqNo ?? 0;
    for (const item of toCreate) {
      await db[model].create({ data: { ...item.data, seqNo: ++seqNo } });
    }
    return { ...summary, committed: true };
  }

  // ==================================================================== write

  private async write(tx: Db, planned: Planned) {
    const seq = new Map<string, number>();
    const next = async (model: string) => {
      if (!seq.has(model)) {
        const last = await tx[model].findFirst({
          orderBy: { seqNo: 'desc' },
          select: { seqNo: true },
        });
        seq.set(model, last?.seqNo ?? 0);
      }
      const value = seq.get(model)! + 1;
      seq.set(model, value);
      return value;
    };
    const slugify = (name: string) =>
      name
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^\w-]/g, '') || 'organization';

    for (const { ref, data } of planned.orgs) {
      let slug = slugify(data.name);
      for (
        let i = 2;
        await tx.organization.findFirst({
          where: { slug },
          select: { id: true },
        });
        i++
      )
        slug = `${slugify(data.name)}-${i}`;
      ref.id = (
        await tx.organization.create({
          data: { ...data, slug, seqNo: await next('organization') },
          select: { id: true },
        })
      ).id;
    }
    for (const { ref, parent, data } of planned.buildings) {
      ref.id = (
        await tx.building.create({
          data: {
            ...data,
            organizationId: parent.id,
            seqNo: await next('building'),
          },
          select: { id: true },
        })
      ).id;
    }
    for (const { ref, parent, data } of planned.floors) {
      ref.id = (
        await tx.floor.create({
          data: { ...data, buildingId: parent.id, seqNo: await next('floor') },
          select: { id: true },
        })
      ).id;
    }
    for (const { ref, parent, data } of planned.rooms) {
      ref.id = (
        await tx.room.create({
          data: { ...data, floorId: parent.id, seqNo: await next('room') },
          select: { id: true },
        })
      ).id;
    }
    for (const ref of planned.deviceTypes) {
      ref.id = (
        await tx.deviceType.create({
          data: { name: ref.label, seqNo: await next('deviceType') },
          select: { id: true },
        })
      ).id;
    }
    for (const ref of planned.equipmentTypes) {
      ref.id = (
        await tx.equipmentType.create({
          data: { name: ref.label, seqNo: await next('equipmentType') },
          select: { id: true },
        })
      ).id;
    }

    // Room numbers → ids, per building, for "connected rooms".
    const roomIndex = async (buildingId: string) => {
      const rooms = await tx.room.findMany({
        where: { floor: { buildingId } },
        select: { id: true, roomNumber: true },
      });
      return new Map<string, string>(
        rooms.map((room: { id: string; roomNumber: string }) => [
          lower(room.roomNumber),
          room.id,
        ]),
      );
    };
    const roomIndexes = new Map<string, Map<string, string>>();
    const lookupRoom = async (roomId: string, number: string) => {
      const room = await tx.room.findUnique({
        where: { id: roomId },
        select: { floor: { select: { buildingId: true } } },
      });
      const buildingId = room.floor.buildingId as string;
      if (!roomIndexes.has(buildingId))
        roomIndexes.set(buildingId, await roomIndex(buildingId));
      return roomIndexes.get(buildingId)!.get(lower(number));
    };

    for (const { ref, parent, type, connected, data } of planned.devices) {
      ref.id = (
        await tx.device.create({
          data: {
            ...data,
            roomId: parent.id,
            deviceTypeId: type.id,
            seqNo: await next('device'),
          },
          select: { id: true },
        })
      ).id;
      for (const number of connected) {
        const roomId = await lookupRoom(parent.id!, number);
        if (roomId && roomId !== parent.id) {
          await tx.deviceRoomMapping.create({
            data: {
              deviceId: ref.id,
              roomId,
              seqNo: await next('deviceRoomMapping'),
            },
          });
        }
      }
    }
    for (const { ref, parent, type, connected, data } of planned.equipment) {
      ref.id = (
        await tx.equipment.create({
          data: {
            ...data,
            roomId: parent.id,
            equipmentTypeId: type.id,
            seqNo: await next('equipment'),
          },
          select: { id: true },
        })
      ).id;
      for (const number of connected) {
        const roomId = await lookupRoom(parent.id!, number);
        if (roomId && roomId !== parent.id) {
          await tx.equipmentRoomMapping.create({
            data: {
              equipmentId: ref.id,
              roomId,
              seqNo: await next('equipmentRoomMapping'),
            },
          });
        }
      }
    }
    for (const { ref, parent, data } of planned.sensors) {
      ref.id = (
        await tx.sensor.create({
          data: { ...data, roomId: parent.id, seqNo: await next('sensor') },
          select: { id: true },
        })
      ).id;
    }
    for (const { ref, parent, lightingId, quantity, tag, name } of planned.lighting) {
      ref.id = (
        await tx.lightingInstallation.create({
          data: {
            lightingId,
            quantity,
            roomId: parent.id,
            seqNo: await next('lightingInstallation'),
          },
          select: { id: true },
        })
      ).id;
      // Own tag: the file's, else "<type tag>-<room number>" (used by data uploads and schematics).
      if (tag || name) await tx.$executeRaw`UPDATE "LightingInstallation" SET "tag" = COALESCE(${tag ?? null}, "tag"), "name" = COALESCE(${name ?? null}, "name") WHERE "id" = ${ref.id}`;
      await tx.$executeRaw`
        UPDATE "LightingInstallation" li SET "tag" = l."tag" || '-' || r."roomNumber"
        FROM "Lighting" l, "Room" r
        WHERE li."id" = ${ref.id} AND l."id" = li."lightingId" AND r."id" = li."roomId" AND li."tag" IS NULL`;
    }

    // Existing items moved to the room given in the file.
    for (const move of planned.moves) {
      const model = move.kind === 'device' ? tx.device : tx.equipment;
      await model.update({
        where: { id: move.id },
        data: { roomId: move.room.id },
      });
    }

    // Empty area fields of existing buildings / rooms.
    for (const fill of planned.fills) {
      for (const [field, value] of Object.entries(fill.data)) {
        const model = fill.model === 'building' ? tx.building : tx.room;
        await model.updateMany({
          where: { id: fill.ref.id, [field]: null },
          data: { [field]: value },
        });
      }
    }

    // HVAC / Other equipment (raw: column added in 20261230100000).
    for (const { ref, category } of planned.categories ?? []) {
      if (ref.id) await tx.$executeRaw`UPDATE "Equipment" SET "category" = ${category} WHERE "id" = ${ref.id}`;
    }

    // Parent meters and meters attached to equipment (by tag, same building).
    const deviceIndexes = new Map<string, Map<string, string>>();
    const deviceByTag = async (buildingId: string, tag: string) => {
      if (!deviceIndexes.has(buildingId)) {
        const devices = await tx.device.findMany({
          where: { room: { floor: { buildingId } } },
          select: { id: true, tag: true },
        });
        deviceIndexes.set(
          buildingId,
          new Map(
            devices.map((d: { id: string; tag: string }) => [
              lower(d.tag),
              d.id,
            ]),
          ),
        );
      }
      return deviceIndexes.get(buildingId)!.get(lower(tag));
    };
    for (const link of planned.links) {
      if (!link.building.id || !link.item.id) continue;
      for (const tag of link.tags) {
        const deviceId = await deviceByTag(link.building.id, tag);
        if (!deviceId || deviceId === link.item.id) continue;
        if (link.kind === 'device-parent')
          await tx.device.update({
            where: { id: link.item.id },
            data: { parentDeviceId: deviceId },
          });
        else {
          const exists = await tx.equipmentDevice.findFirst({
            where: { equipmentId: link.item.id, deviceId },
            select: { id: true },
          });
          if (!exists)
            await tx.equipmentDevice.create({
              data: {
                equipmentId: link.item.id,
                deviceId,
                seqNo: await next('equipmentDevice'),
              },
            });
        }
      }
    }
    // Equipment with one meter: its kW parameters are measured by that meter.
    const linkedBuildings = new Set(
      planned.links.map((l) => l.building.id).filter(Boolean) as string[],
    );
    for (const buildingId of linkedBuildings)
      await tx.$executeRaw(LINK_SOURCE_METERS_SQL(buildingId));
  }
}
