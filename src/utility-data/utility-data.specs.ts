/**
 * Field specs for the utility-data tables. One generic service validates and
 * writes all of them, for single records (forms) and CSV imports alike.
 */
export type FieldType = 'string' | 'number' | 'int' | 'date' | 'bool' | 'json';

export type FieldSpec = {
  type: FieldType;
  required?: boolean;
  /** Stored in upper case with spaces → "_" (codes such as ELECTRICITY). */
  code?: boolean;
  oneOf?: string[];
  default?: unknown;
  /** Extra header names accepted in CSV files (compared without case / punctuation). */
  aliases?: string[];
  /** Number stored as a fraction: "-22%" → -0.22 (plain numbers are kept). */
  fraction?: boolean;
};

export type TableSpec = {
  model: string;
  label: string;
  fields: Record<string, FieldSpec>;
  orderBy: Record<string, 'asc' | 'desc'>[];
  /** Fields that identify a record for "update if it exists" on import. */
  upsertKey?: string[];
};

export const UTILITIES = ['ELECTRICITY', 'WATER', 'COOLING', 'GAS'];

export const FACTOR_KINDS = [
  'GRID_ELECTRICITY',
  'TD_LOSS_RATE',
  'TD_ELECTRICITY',
  'WATER_SUPPLY',
  'WASTEWATER',
  'OTHER',
];

export const TABLES: Record<string, TableSpec> = {
  'emission-factors': {
    model: 'emissionFactor',
    label: 'emission factor',
    orderBy: [{ kind: 'asc' }, { createdAt: 'desc' }],
    upsertKey: ['kind', 'name'],
    fields: {
      kind: {
        type: 'string',
        required: true,
        code: true,
        oneOf: FACTOR_KINDS,
        aliases: ['type', 'factorkind'],
      },
      name: {
        type: 'string',
        required: true,
        aliases: ['factor', 'factorname'],
      },
      value: { type: 'number', required: true },
      unit: { type: 'string', required: true },
      scope: { type: 'int', aliases: ['ghgscope'] },
      source: { type: 'string' },
      notes: { type: 'string', aliases: ['remarks', 'datatyperemarks'] },
      validFrom: { type: 'date', aliases: ['from'] },
      validTo: { type: 'date', aliases: ['to'] },
    },
  },
  tariffs: {
    model: 'utilityTariff',
    label: 'tariff',
    orderBy: [{ utility: 'asc' }, { createdAt: 'desc' }],
    upsertKey: ['utility', 'name'],
    fields: {
      utility: { type: 'string', required: true, code: true, oneOf: UTILITIES },
      name: {
        type: 'string',
        required: true,
        aliases: ['tariff', 'tariffname'],
      },
      rate: { type: 'number', required: true, aliases: ['price', 'value'] },
      unit: { type: 'string', required: true },
      currency: { type: 'string', default: 'AED' },
      source: { type: 'string' },
      notes: { type: 'string', aliases: ['remarks'] },
      validFrom: { type: 'date', aliases: ['from'] },
      validTo: { type: 'date', aliases: ['to'] },
    },
  },
  bills: {
    model: 'utilityBill',
    label: 'bill',
    orderBy: [{ utility: 'asc' }, { periodStart: 'asc' }],
    upsertKey: ['utility', 'accountNumber', 'periodStart'],
    fields: {
      utility: { type: 'string', required: true, code: true, oneOf: UTILITIES },
      accountNumber: {
        type: 'string',
        default: '',
        aliases: ['account', 'meterreference', 'meterref'],
      },
      periodStart: {
        type: 'date',
        required: true,
        aliases: ['start', 'from', 'month'],
      },
      periodEnd: { type: 'date', aliases: ['end', 'to'] },
      consumption: {
        type: 'number',
        aliases: ['usage', 'quantity', 'consumptionkwh', 'consumptionm3'],
      },
      unit: { type: 'string', required: true },
      cost: { type: 'number', aliases: ['amount', 'costaed'] },
      currency: { type: 'string', default: 'AED' },
      status: {
        type: 'string',
        code: true,
        default: 'ACTUAL',
        oneOf: ['ACTUAL', 'ESTIMATED', 'MISSING', 'COMMISSIONING'],
      },
      remarks: { type: 'string', aliases: ['notes', 'datatyperemarks'] },
      source: { type: 'string' },
    },
  },
  calibrations: {
    model: 'calibrationResult',
    label: 'calibration result',
    orderBy: [{ createdAt: 'desc' }],
    upsertKey: ['name'],
    fields: {
      name: { type: 'string', required: true },
      utility: {
        type: 'string',
        code: true,
        default: 'ELECTRICITY',
        oneOf: UTILITIES,
      },
      method: { type: 'string' },
      periodFrom: { type: 'date', aliases: ['from'] },
      periodTo: { type: 'date', aliases: ['to'] },
      points: { type: 'int', aliases: ['n', 'periods', 'months'] },
      nmbe: { type: 'number', fraction: true },
      cvrmse: { type: 'number', fraction: true, aliases: ['cv'] },
      nmbeLimit: { type: 'number', fraction: true },
      cvrmseLimit: { type: 'number', fraction: true },
      passed: { type: 'bool', aliases: ['pass', 'meetsguideline14', 'meets'] },
      comparedWith: { type: 'string', aliases: ['compared', 'basis'] },
      notes: { type: 'string', aliases: ['remarks'] },
      details: { type: 'json' },
    },
  },
  benchmarks: {
    model: 'benchmark',
    label: 'benchmark',
    orderBy: [
      { metric: 'asc' },
      { isPrimary: 'desc' },
      { normalizedValue: 'asc' },
    ],
    upsertKey: ['metric', 'name', 'statistic', 'appliesTo'],
    fields: {
      kind: {
        type: 'string',
        code: true,
        default: 'BENCHMARK',
        oneOf: ['BENCHMARK', 'TARGET'],
      },
      metric: {
        type: 'string',
        required: true,
        code: true,
        oneOf: ['EUI', 'WUI', 'CARBON_INTENSITY', 'ECI', 'OTHER'],
      },
      appliesTo: {
        type: 'string',
        code: true,
        default: 'WHOLE_BUILDING',
        oneOf: ['WHOLE_BUILDING', 'TENANT', 'LANDLORD'],
      },
      name: {
        type: 'string',
        required: true,
        aliases: ['source_name', 'benchmark'],
      },
      category: { type: 'string' },
      statistic: { type: 'string', aliases: ['basis', 'table'] },
      value: { type: 'number', required: true, aliases: ['publishedvalue'] },
      unit: { type: 'string', required: true },
      normalizedValue: {
        type: 'number',
        aliases: ['normalised', 'normalized', 'dashboardvalue'],
      },
      source: { type: 'string' },
      notes: { type: 'string', aliases: ['remarks'] },
      isPrimary: { type: 'bool', default: false, aliases: ['primary', 'main'] },
    },
  },
};

export const squash = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]/g, '');

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

/**
 * Dates: ISO ("2026-01-01"), "2026-01" (month), "Jan-26" / "January 2026",
 * or dd/mm/yyyy. Returned as UTC midnight.
 */
export function parseDate(input: unknown): Date | null {
  if (input instanceof Date)
    return Number.isNaN(input.getTime()) ? null : input;
  const text = String(input ?? '').trim();
  if (!text) return null;
  let m = text.match(/^(\d{4})-(\d{1,2})$/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, 1));
  m = text.match(/^([A-Za-z]{3,9})[\s\-/']*(\d{2}|\d{4})$/);
  if (m) {
    const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (month >= 0) {
      const year = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
      return new Date(Date.UTC(year, month, 1));
    }
  }
  m = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  m = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Numbers: "1,234.5"; with `fraction`, "-22%" → -0.22 and "±5%" → 0.05. */
export function parseNumber(input: unknown, fraction = false): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  let text = String(input ?? '').trim();
  if (!text || text === '-' || /^n\/?a$/i.test(text)) return null;
  const percent = text.endsWith('%');
  text = text.replace(/[%±,\s]/g, '').replace(/[−–]/g, '-');
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return percent && fraction ? value / 100 : value;
}

export function parseBool(input: unknown): boolean | null {
  if (typeof input === 'boolean') return input;
  const text = String(input ?? '')
    .trim()
    .toLowerCase();
  if (!text) return null;
  if (['yes', 'y', 'true', '1', 'pass', 'passed', 'met'].includes(text))
    return true;
  if (['no', 'n', 'false', '0', 'fail', 'failed', 'not met'].includes(text))
    return false;
  return null;
}
