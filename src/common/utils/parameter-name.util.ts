/**
 * Parameter names that mean the same thing are stored under one name.
 * "Fan input" (as some model exports call it) is stored as "Fan power":
 * "Fan input" → "Fan power", "Supply fan input" → "Supply fan power".
 */
export function canonicalParameterName(name: string): string;
export function canonicalParameterName(name: string | null | undefined): string | null | undefined;
export function canonicalParameterName(name: string | null | undefined) {
  if (typeof name !== 'string') return name;
  return name.replace(/\b(fan)[\s_-]*input\b/gi, (_m, fan: string) => `${fan} power`);
}
