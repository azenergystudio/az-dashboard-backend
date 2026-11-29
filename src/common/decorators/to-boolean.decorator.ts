import { Transform } from 'class-transformer';

/**
 * Query-string booleans arrive as "true"/"false". `@Type(() => Boolean)` turns
 * the string "false" into `true`, so use this instead.
 */
export const ToBoolean = () =>
  Transform(({ value }) => {
    if (value === 'true' || value === true || value === '1') return true;
    if (value === 'false' || value === false || value === '0') return false;
    return value;
  });
