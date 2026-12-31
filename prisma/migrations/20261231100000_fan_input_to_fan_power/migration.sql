-- "Fan input" is stored as "Fan power" ("Supply fan input" → "Supply fan power").
-- Renamed only where that name is still free; a clash is left as it is so no data is merged blindly.
UPDATE "Parameter" p
SET "name" = regexp_replace(p."name", '\m(fan)[\s_-]*input\M', '\1 power', 'gi')
WHERE p."name" ~* '\mfan[\s_-]*input\M'
  AND NOT EXISTS (
    SELECT 1 FROM "Parameter" q
    WHERE lower(q."name") = lower(regexp_replace(p."name", '\m(fan)[\s_-]*input\M', '\1 power', 'gi'))
  );
