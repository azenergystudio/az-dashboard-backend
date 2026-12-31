import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';

/** One drawn shape; `links` = what it stands for (rooms, devices, equipment, sensors, lighting). */
export type SchematicShape = {
  id: string;
  kind: 'polygon' | 'rect' | 'marker' | 'line' | 'text';
  points: { x: number; y: number }[];
  label?: string;
  color?: string;
  links: { type: 'ROOM' | 'DEVICE' | 'EQUIPMENT' | 'SENSOR' | 'LIGHTING'; id: string }[];
  /** Connector only: the two shapes it joins (they then act as one group). */
  connects?: [string, string];
  /** What the drawing shows on the shape: its label, the linked tags, or nothing. */
  labelMode?: 'label' | 'tag' | 'none';
  decor?: boolean;
  style?: 'cover' | 'erase';
  fill?: string;
  size?: number;
  fontSize?: number;
  textColor?: string;
  labelAt?: { x: number; y: number };
};

export type SaveSchematicInput = {
  buildingId?: string;
  floorId?: string | null;
  name?: string;
  image?: string | null;
  width?: number | null;
  height?: number | null;
  shapes?: SchematicShape[];
};

const LINK_TYPES = new Set(['ROOM', 'DEVICE', 'EQUIPMENT', 'SENSOR', 'LIGHTING']);

/**
 * Schematics: a drawing (own image or the floor plan) with shapes linked
 * straight to rooms, devices, equipment, sensors or lighting. Raw SQL: the
 * table is added in 20261228200000.
 */
@Injectable()
export class SchematicsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  private clean(shapes: unknown): SchematicShape[] {
    if (!Array.isArray(shapes)) return [];
    if (shapes.length > 5000) throw new BadRequestException('At most 5,000 shapes.');
    return shapes.map((raw: any) => ({
      id: String(raw?.id || randomUUID()),
      kind: ['polygon', 'rect', 'marker', 'line', 'text'].includes(raw?.kind) ? raw.kind : 'polygon',
      points: (Array.isArray(raw?.points) ? raw.points : [])
        .slice(0, 500)
        .map((p: any) => ({ x: Number(p?.x) || 0, y: Number(p?.y) || 0 })),
      // Labels and text may span lines (Enter).
      label: raw?.label ? String(raw.label).slice(0, 600) : undefined,
      color: raw?.color && /^#[0-9a-f]{3,8}$/i.test(raw.color) ? raw.color : undefined,
      links: (Array.isArray(raw?.links) ? raw.links : [])
        .filter((l: any) => LINK_TYPES.has(l?.type) && typeof l?.id === 'string')
        .slice(0, 50)
        .map((l: any) => ({ type: l.type, id: l.id })),
      connects:
        Array.isArray(raw?.connects) && raw.connects.length === 2 && raw.connects.every((x: unknown) => typeof x === 'string')
          ? [raw.connects[0], raw.connects[1]]
          : undefined,
      labelMode: ['label', 'tag', 'none'].includes(raw?.labelMode) ? raw.labelMode : undefined,
      // Part of the drawing only (not a link): plain shapes, lines, text, covers.
      decor: raw?.decor === true ? true : undefined,
      /** 'cover': an opaque box that hides text already printed on the image. */
      style: raw?.style === 'cover' || raw?.style === 'erase' ? raw.style : undefined,
      /** Eraser width in image pixels. */
      size: Number.isFinite(Number(raw?.size)) && Number(raw.size) > 0 ? Math.min(1000, Number(raw.size)) : undefined,
      fill: raw?.fill && /^#[0-9a-f]{3,8}$/i.test(raw.fill) ? raw.fill : undefined,
      fontSize: Number.isFinite(Number(raw?.fontSize)) && Number(raw.fontSize) > 0 ? Math.min(400, Number(raw.fontSize)) : undefined,
      textColor: raw?.textColor && /^#[0-9a-f]{3,8}$/i.test(raw.textColor) ? raw.textColor : undefined,
      // A label moved away from its shape (image pixels, absolute position).
      labelAt:
        raw?.labelAt && Number.isFinite(Number(raw.labelAt.x)) && Number.isFinite(Number(raw.labelAt.y))
          ? { x: Number(raw.labelAt.x), y: Number(raw.labelAt.y) }
          : undefined,
    }));
  }

  private async row(id: string) {
    const rows = await this.prisma.$queryRaw<any[]>`SELECT * FROM "Schematic" WHERE "id" = ${id}`;
    if (!rows[0]) throw new NotFoundException('Schematic not found.');
    return rows[0];
  }

  async list(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    return this.prisma.$queryRaw`
      SELECT s."id", s."buildingId", s."floorId", s."name", s."width", s."height",
             jsonb_array_length(s."shapes")::int AS "shapeCount", (s."image" IS NOT NULL) AS "hasImage",
             s."createdAt", s."updatedAt", f."name" AS "floorName"
      FROM "Schematic" s LEFT JOIN "Floor" f ON f."id" = s."floorId"
      WHERE s."buildingId" = ${buildingId}
      ORDER BY s."name"`;
  }

  async get(user: AuthenticatedUser, id: string) {
    const row = await this.row(id);
    await this.tenancy.assertBuilding(user, row.buildingId);
    return row;
  }

  async create(user: AuthenticatedUser, input: SaveSchematicInput) {
    if (!input.buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, input.buildingId);
    const name = (input.name ?? '').trim() || 'Schematic';
    const id = `sch_${randomUUID()}`;
    await this.prisma.$executeRaw`
      INSERT INTO "Schematic" ("id", "buildingId", "floorId", "name", "image", "width", "height", "shapes", "updatedAt")
      VALUES (${id}, ${input.buildingId}, ${input.floorId ?? null}, ${name}, ${input.image ?? null},
              ${input.width ?? null}, ${input.height ?? null}, ${JSON.stringify(this.clean(input.shapes))}::jsonb, NOW())`;
    return this.row(id);
  }

  async update(user: AuthenticatedUser, id: string, input: SaveSchematicInput) {
    const current = await this.get(user, id);
    await this.prisma.$executeRaw`
      UPDATE "Schematic" SET
        "name" = ${input.name !== undefined ? input.name.trim() || current.name : current.name},
        "floorId" = ${input.floorId !== undefined ? input.floorId : current.floorId},
        "image" = ${input.image !== undefined ? input.image : current.image},
        "width" = ${input.width !== undefined ? input.width : current.width},
        "height" = ${input.height !== undefined ? input.height : current.height},
        "shapes" = ${JSON.stringify(input.shapes !== undefined ? this.clean(input.shapes) : current.shapes)}::jsonb,
        "updatedAt" = NOW()
      WHERE "id" = ${id}`;
    return this.row(id);
  }

  async remove(user: AuthenticatedUser, id: string) {
    await this.get(user, id);
    await this.prisma.$executeRaw`DELETE FROM "Schematic" WHERE "id" = ${id}`;
    return { deleted: true };
  }

  /** Everything a shape can be linked to in a building. */
  async targets(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    return this.prisma.$queryRaw`
      SELECT 'ROOM' AS type, r."id", r."roomNumber" AS tag, r."name", f."name" AS floor, r."floorId"
        FROM "Room" r JOIN "Floor" f ON f."id" = r."floorId" WHERE f."buildingId" = ${buildingId}
      UNION ALL
      SELECT 'DEVICE', d."id", d."tag", d."name", f."name", r."floorId"
        FROM "Device" d JOIN "Room" r ON r."id" = d."roomId" JOIN "Floor" f ON f."id" = r."floorId" WHERE f."buildingId" = ${buildingId}
      UNION ALL
      SELECT 'EQUIPMENT', e."id", e."tag", e."name", f."name", r."floorId"
        FROM "Equipment" e JOIN "Room" r ON r."id" = e."roomId" JOIN "Floor" f ON f."id" = r."floorId" WHERE f."buildingId" = ${buildingId}
      UNION ALL
      SELECT 'SENSOR', s."id", s."tag", s."name", f."name", r."floorId"
        FROM "Sensor" s JOIN "Room" r ON r."id" = s."roomId" JOIN "Floor" f ON f."id" = r."floorId" WHERE f."buildingId" = ${buildingId}
      UNION ALL
      SELECT 'LIGHTING', li."id", COALESCE(li."tag", l."tag"), COALESCE(li."name", l."name"), f."name", r."floorId"
        FROM "LightingInstallation" li JOIN "Lighting" l ON l."id" = li."lightingId"
        JOIN "Room" r ON r."id" = li."roomId" JOIN "Floor" f ON f."id" = r."floorId" WHERE f."buildingId" = ${buildingId}
      ORDER BY 1, 3`;
  }
}
