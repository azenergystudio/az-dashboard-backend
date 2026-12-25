import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { supportLockedError } from '../support/support-access.service';

export const ROLE_NAMES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ORGANIZATION_ADMIN: 'ORGANIZATION_ADMIN',
  USER: 'USER',
} as const;

/** Header the frontend sends when a super admin has an organization selected. */
export const ORGANIZATION_HEADER = 'x-organization-id';

export function isSuperAdmin(
  user?: Pick<AuthenticatedUser, 'roleName'> | null,
) {
  return user?.roleName === ROLE_NAMES.SUPER_ADMIN;
}

/**
 * Central organization (tenant) boundary.
 *
 * Rules
 * - Super admin: may act on any organization. The organization comes from an
 *   explicit value (body/query) or the X-Organization-Id header; when neither is
 *   present, list endpoints return every organization.
 * - Everyone else: the organization ALWAYS comes from the authenticated user
 *   (JWT + database). Values sent by the client are ignored, so an organization
 *   admin can never read or write another organization's data.
 */
@Injectable()
export class TenancyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Organization to filter list queries by.
   * Returns undefined only for a super admin with no organization selected (= all).
   */
  scopeOrganizationId(
    user: AuthenticatedUser,
    requested?: string | null,
  ): string | undefined {
    if (isSuperAdmin(user)) {
      const value = (requested ?? user.selectedOrganizationId ?? '').trim();
      if (value && user.lockedOrganizationIds?.includes(value))
        throw supportLockedError();
      return value || undefined;
    }

    if (!user.organizationId) {
      throw new ForbiddenException(
        'Your account is not assigned to an organization.',
      );
    }

    return user.organizationId;
  }

  /** Organization required for create operations. */
  async requireOrganizationId(
    user: AuthenticatedUser,
    requested?: string | null,
  ): Promise<string> {
    const organizationId = this.scopeOrganizationId(user, requested);

    if (!organizationId) {
      throw new BadRequestException(
        'Select an organization first (organizationId is required).',
      );
    }

    if (isSuperAdmin(user)) {
      const organization = await this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { id: true },
      });
      if (!organization) throw new NotFoundException('Organization not found.');
    }

    return organizationId;
  }

  // ------------------------------------------------------------------
  // Prisma `where` fragments, one per level of the hierarchy.
  // An empty object means "no restriction" (super admin, all orgs).
  // ------------------------------------------------------------------

  /**
   * `organizationId` condition: one organization, or — for a super admin with
   * "all organizations" — every organization except those whose support
   * access is switched off. Empty object = no restriction.
   */
  organizationFilter(
    user: AuthenticatedUser,
    requested?: string | null,
  ): { organizationId?: any } {
    const organizationId = this.scopeOrganizationId(user, requested);
    if (organizationId) return { organizationId };
    const locked = user.lockedOrganizationIds ?? [];
    return locked.length ? { organizationId: { notIn: locked } } : {};
  }

  /**
   * Building condition: the organization boundary, plus – for users with the
   * USER role – only the buildings they were given (none given = none seen).
   */
  buildingWhere(user: AuthenticatedUser, requested?: string | null): Record<string, any> {
    const filter: Record<string, any> = { ...this.organizationFilter(user, requested) };
    // USER role: only buildings ticked for them. Expressed through the relation,
    // never through `id`, so callers can still add { id: requestedId } safely.
    if (!isSuperAdmin(user) && user.buildingIds) filter.userAccess = { some: { userId: user.id } };
    return filter;
  }

  floorWhere(user: AuthenticatedUser, requested?: string | null) {
    const filter = this.buildingWhere(user, requested);
    return Object.keys(filter).length ? { building: filter } : {};
  }

  roomWhere(user: AuthenticatedUser, requested?: string | null) {
    const filter = this.buildingWhere(user, requested);
    return Object.keys(filter).length ? { floor: { building: filter } } : {};
  }

  /** For records attached to a room: devices, equipment, sensors, lighting installations. */
  inRoomWhere(user: AuthenticatedUser, requested?: string | null) {
    const filter = this.buildingWhere(user, requested);
    return Object.keys(filter).length ? { room: { floor: { building: filter } } } : {};
  }

  // ------------------------------------------------------------------
  // Ownership assertions. They answer "not found" instead of "forbidden"
  // so another organization's IDs are not confirmed to exist.
  // ------------------------------------------------------------------

  async assertOrganization(user: AuthenticatedUser, organizationId: string) {
    if (!isSuperAdmin(user) && user.organizationId !== organizationId) {
      throw new NotFoundException('Organization not found.');
    }
    if (
      isSuperAdmin(user) &&
      user.lockedOrganizationIds?.includes(organizationId)
    )
      throw supportLockedError();
  }

  async assertBuilding(user: AuthenticatedUser, buildingId: string) {
    const building = await this.prisma.building.findFirst({
      where: { id: buildingId, ...this.buildingWhere(user) },
      select: { id: true, organizationId: true },
    });
    if (!building) throw new NotFoundException('Building not found.');
    return building;
  }

  async assertFloor(user: AuthenticatedUser, floorId: string) {
    const floor = await this.prisma.floor.findFirst({
      where: { id: floorId, ...this.floorWhere(user) },
      select: { id: true, buildingId: true },
    });
    if (!floor) throw new NotFoundException('Floor not found.');
    return floor;
  }

  async assertRoom(user: AuthenticatedUser, roomId: string) {
    const room = await this.prisma.room.findFirst({
      where: { id: roomId, ...this.roomWhere(user) },
      select: { id: true, floorId: true },
    });
    if (!room) throw new NotFoundException('Room not found.');
    return room;
  }

  async assertDevice(user: AuthenticatedUser, deviceId: string) {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, ...this.inRoomWhere(user) },
      select: { id: true, roomId: true },
    });
    if (!device) throw new NotFoundException('Device not found.');
    return device;
  }

  async assertEquipment(user: AuthenticatedUser, equipmentId: string) {
    const equipment = await this.prisma.equipment.findFirst({
      where: { id: equipmentId, ...this.inRoomWhere(user) },
      select: { id: true, roomId: true },
    });
    if (!equipment) throw new NotFoundException('Equipment not found.');
    return equipment;
  }

  /**
   * Live (measured) data can never be re-created, so only a super admin may
   * permanently delete a building, floor, room, device or equipment item that
   * has any. Organization admins can still deactivate it.
   */
  async assertMayDeletePermanently(
    user: AuthenticatedUser,
    target: {
      buildingId?: string;
      floorId?: string;
      roomId?: string;
      entityId?: string;
    },
  ) {
    if (isSuperAdmin(user)) return;
    const [row] = target.buildingId
      ? await this.prisma.$queryRaw<
          { found: boolean }[]
        >`SELECT EXISTS (SELECT 1 FROM "LiveData" WHERE "buildingId" = ${target.buildingId}) AS found`
      : target.entityId
        ? await this.prisma.$queryRaw<
            { found: boolean }[]
          >`SELECT EXISTS (SELECT 1 FROM "LiveData" WHERE "entityId" = ${target.entityId}) AS found`
        : target.roomId
          ? await this.prisma.$queryRaw<{ found: boolean }[]>`
              SELECT EXISTS (SELECT 1 FROM "LiveData" t
                LEFT JOIN "Device" d ON d."id" = t."deviceId" LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
                WHERE COALESCE(d."roomId", e."roomId") = ${target.roomId}) AS found`
          : await this.prisma.$queryRaw<{ found: boolean }[]>`
              SELECT EXISTS (SELECT 1 FROM "LiveData" t
                LEFT JOIN "Device" d ON d."id" = t."deviceId" LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
                JOIN "Room" r ON r."id" = COALESCE(d."roomId", e."roomId")
                WHERE r."floorId" = ${target.floorId ?? ''}) AS found`;
    if (row?.found) {
      throw new ForbiddenException(
        'This contains live (measured) data that cannot be recovered once deleted, so only a super admin can delete it permanently. You can deactivate it instead.',
      );
    }
  }
}
