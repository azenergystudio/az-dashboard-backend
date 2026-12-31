import { BadRequestException } from '@nestjs/common';

/**
 * Predicted-data categories (see PredictedCategory in schema.prisma).
 *   Baseline  – the calibrated model: PredictedData table + PROPOSED energy scenario.
 *   Reference – an older reference design model: BASELINE energy scenario.
 *   Others    – ECM1, ECM2 …: PredictedCategoryData table + CATEGORY energy scenarios.
 * Baseline data is therefore never touched by other categories.
 */
export type CategoryRow = {
  id: string;
  buildingId: string;
  name: string;
  code: string;
  description: string | null;
  isBaseline: boolean;
  energyScenarioType: string;
  sortOrder: number;
};

/** "ECM 1" / "ecm-1" → "ECM1". */
export function categoryCode(name: string) {
  return name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '')
    .toUpperCase()
    .slice(0, 40);
}

const GENERIC = new Set(
  'PREDICTED METERS METER HOURLY DAILY MONTHLY EQUIPMENT DEVICES DEVICE WATER ENERGY END USE ENDUSE PROPOSED WEATHER DATA FILE CLEAN EXPORT FINAL CSV XLSX XLS SHEET MODEL RESULTS RESULT'.split(' '),
);

/**
 * Category written in a file name, e.g.
 *   "05_predicted_meters_hourly_ECM1.csv" → ECM1
 *   "0506 Chiller data - Baseline.xlsx"   → Baseline
 *   "08_end_use [ECM 2].csv"              → ECM 2
 * Returns null when the name carries no category.
 */
export function categoryFromFileName(fileName?: string | null): string | null {
  if (!fileName) return null;
  const base = fileName.replace(/\.[A-Za-z0-9]+$/, '');
  const bracket = base.match(/[[(]([^\])]{1,40})[\])]/);
  if (bracket) return bracket[1].trim();
  const known = base.match(/(?:^|[^A-Za-z0-9])(baseline|reference|ecm[\s-]?\d+[a-z]?)(?=$|[^A-Za-z0-9])/i);
  if (known) {
    const raw = known[1];
    return /^ecm/i.test(raw) ? raw.toUpperCase().replace(/[\s-]/g, '') : raw[0].toUpperCase() + raw.slice(1).toLowerCase();
  }
  const parts = base.split(/[\s_\-.]+/).filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last || /^\d+$/.test(last) || GENERIC.has(last.toUpperCase()) || last.length < 2) return null;
  return parts.length > 1 ? last : null;
}

/** The building's Baseline category (created when missing). */
export async function ensureBaseline(db: any, buildingId: string): Promise<CategoryRow> {
  const found = await db.predictedCategory.findFirst({ where: { buildingId, isBaseline: true } });
  if (found) return found;
  return db.predictedCategory.upsert({
    where: { buildingId_code: { buildingId, code: 'BASELINE' } },
    update: { isBaseline: true, energyScenarioType: 'PROPOSED' },
    create: {
      buildingId,
      name: 'Baseline',
      code: 'BASELINE',
      description: 'Calibrated energy model of the building as it is.',
      isBaseline: true,
      energyScenarioType: 'PROPOSED',
      sortOrder: 0,
    },
  });
}

/**
 * Category for an upload / delete.
 *   categoryId   – an existing category of this building;
 *   categoryName – found by code, or created when `create` is true (preview: reported as new);
 *   neither      – legacy request: ENERGY scenarioType BASELINE → Reference, otherwise Baseline.
 */
export async function resolveCategory(
  db: any,
  buildingId: string,
  input: { categoryId?: string; categoryName?: string; categoryDescription?: string; scenarioType?: string },
  create: boolean,
): Promise<{ category: CategoryRow | null; isNew: boolean; name: string }> {
  if (input.categoryId) {
    const category = await db.predictedCategory.findFirst({ where: { id: input.categoryId, buildingId } });
    if (!category) throw new BadRequestException('That predicted-data category does not belong to this building.');
    if (create && input.categoryDescription !== undefined && input.categoryDescription !== (category.description ?? '')) {
      return {
        category: await db.predictedCategory.update({
          where: { id: category.id },
          data: { description: input.categoryDescription.trim() || null },
        }),
        isNew: false,
        name: category.name,
      };
    }
    return { category, isNew: false, name: category.name };
  }
  let name = input.categoryName?.trim();
  if (!name) {
    if (input.scenarioType === 'BASELINE') name = 'Reference';
    else return { category: await ensureBaseline(db, buildingId), isNew: false, name: 'Baseline' };
  }
  if (name.length > 60) throw new BadRequestException('Category names can be at most 60 characters.');
  const code = categoryCode(name);
  if (!code) throw new BadRequestException('The category name needs at least one letter or digit.');
  if (code === 'BASELINE') return { category: await ensureBaseline(db, buildingId), isNew: false, name: 'Baseline' };
  // Categories are model runs (Baseline, ECM1, ECM2 …), not kinds of items: data for HVAC or
  // Other equipment, lighting, sensors or devices goes into Baseline (or an ECM) under its item.
  if (/^(OTHER_?EQUIPMENTS?|HVAC_?EQUIPMENTS?|EQUIPMENTS?|LIGHTINGS?|SENSORS?|DEVICES?|METERS?)$/.test(code))
    throw new BadRequestException(`"${name}" is a kind of item, not a model run. Upload it into Baseline (or an ECM) as ${name} data instead.`);
  const existing = await db.predictedCategory.findUnique({ where: { buildingId_code: { buildingId, code } } });
  if (existing) {
    if (create && input.categoryDescription !== undefined && input.categoryDescription.trim() !== (existing.description ?? '')) {
      return {
        category: await db.predictedCategory.update({
          where: { id: existing.id },
          data: { description: input.categoryDescription.trim() || null },
        }),
        isNew: false,
        name: existing.name,
      };
    }
    return { category: existing, isNew: false, name: existing.name };
  }
  if (!create) return { category: null, isNew: true, name };
  await ensureBaseline(db, buildingId);
  const count = await db.predictedCategory.count({ where: { buildingId } });
  const category = await db.predictedCategory.create({
    data: {
      buildingId,
      name,
      code,
      description: input.categoryDescription?.trim() || null,
      isBaseline: false,
      energyScenarioType: code === 'REFERENCE' ? 'BASELINE' : 'CATEGORY',
      sortOrder: count,
    },
  });
  return { category, isNew: true, name };
}
