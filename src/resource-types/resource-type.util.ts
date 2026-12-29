import { Prisma } from '../generated/prisma/client';

/** A resource type as used in SQL (see ResourceType in schema.prisma). */
export type ResourceDef = {
  key: string;
  name: string;
  unit: string;
  keyword: string;
  units: Record<string, number>;
  aggregation: string;
};

/** Accepted units, lower-case, with their factor to the display unit. */
export function unitMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    const key = String(k).trim().toLowerCase();
    const n = Number(v);
    if (key && Number.isFinite(n) && n > 0) out[key] = n;
  }
  return out;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** SQL condition on parameter alias `p`: name contains the keyword and the unit is accepted. */
export function resourceFilter(def: ResourceDef, p = 'p') {
  const units = Object.keys(unitMap(def.units));
  if (!units.length) return Prisma.sql`FALSE`;
  return Prisma.sql`${Prisma.raw(`${p}."name"`)} ~* ${escapeRegex(def.keyword.trim())}
    AND lower(trim(${Prisma.raw(`${p}."unit"`)})) IN (${Prisma.join(units)})`;
}

/** SQL factor that converts a value in the parameter's unit to the display unit. */
export function resourceFactor(def: ResourceDef, p = 'p') {
  const entries = Object.entries(unitMap(def.units));
  if (!entries.length) return Prisma.sql`1`;
  return Prisma.sql`(CASE lower(trim(${Prisma.raw(`${p}."unit"`)})) ${Prisma.join(
    entries.map(([u, f]) => Prisma.sql`WHEN ${u} THEN ${f}::float`),
    ' ',
  )} ELSE 1 END)`;
}
