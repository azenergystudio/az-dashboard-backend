#!/usr/bin/env node
/**
 * API smoke test — calls every read (GET) endpoint the dashboard uses and
 * prints one line per call with its HTTP status. Nothing is created or changed.
 *
 *   node scripts/api-check.mjs <email> <password> [apiUrl]
 *
 * apiUrl defaults to http://localhost:3001. Run it once as the super admin and
 * once as an organization admin / user to check permissions as well.
 * Exit code is 1 when any call returns 404 or 5xx.
 */
const [email, password, base = process.env.API_URL ?? 'http://localhost:3001'] =
  process.argv.slice(2);
if (!email || !password) {
  console.error(
    'Usage: node scripts/api-check.mjs <email> <password> [apiUrl]',
  );
  process.exit(2);
}

let token = '';
const results = [];

async function call(path, { method = 'GET', body, expect } = {}) {
  const started = Date.now();
  let status = 0;
  let data = null;
  let note = '';
  try {
    const response = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    status = response.status;
    const text = await response.text();
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (status >= 400)
      note =
        typeof data === 'object' && data
          ? String(data.message ?? '')
          : String(data).slice(0, 120);
  } catch (error) {
    note = `network error: ${error.message}`;
  }
  const ms = Date.now() - started;
  results.push({ method, path, status, ms, note, expect });
  return data;
}

const first = (value) =>
  Array.isArray(value)
    ? value[0]
    : Array.isArray(value?.data)
      ? value.data[0]
      : undefined;
const q = (params) =>
  '?' +
  new URLSearchParams(
    Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== '',
    ),
  ).toString();

const login = await call('/auth/login', {
  method: 'POST',
  body: { email, password },
});
token = login?.accessToken ?? '';
if (!token) {
  console.error(`Login failed (${results[0].status}): ${results[0].note}`);
  process.exit(1);
}

const me = await call('/auth/me');
const isSuper = me?.role?.name === 'SUPER_ADMIN';

const org = first(await call('/organizations' + q({ limit: 5 })));
const building = first(await call('/buildings' + q({ limit: 5 })));
const b = building?.id;
const floor = first(await call('/floors' + q({ buildingId: b, limit: 5 })));
const room = first(await call('/rooms' + q({ buildingId: b, limit: 5 })));
const device = first(await call('/devices' + q({ buildingId: b, limit: 5 })));
const equipment = first(
  await call('/equipments' + q({ buildingId: b, limit: 5 })),
);
const role = first(await call('/roles'));
const user = first(await call('/users' + q({ limit: 5 })));
const permission = first(await call('/permissions' + q({ limit: 5 })));
const parameter = first(await call('/parameters' + q({ limit: 5 })));
const deviceType = first(await call('/device-types' + q({ limit: 5 })));
const equipmentType = first(await call('/equipment-types' + q({ limit: 5 })));
const lighting = first(await call('/lighting' + q({ limit: 5 })));
const installation = first(
  await call('/lighting-installations' + q({ buildingId: b, limit: 5 })),
);
const sensor = first(await call('/sensors' + q({ buildingId: b, limit: 5 })));
const deployment = first(await call('/deployments' + q({ limit: 5 })));
const template = first(await call('/parameter-templates' + q({ limit: 5 })));
if (template) await call(`/parameter-templates/${template.id}`);
await call('/support/access/me');
if (isSuper) {
  await call('/support/access');
  await call('/support/activity' + q({ limit: 5 }));
  await call('/support/health');
}
const drm = first(
  await call('/device-room-mappings' + q({ buildingId: b, limit: 5 })),
);

if (org) await call(`/organizations/${org.id}`);
if (b) {
  await call(`/buildings/${b}`);
  await call('/dashboard' + q({ buildingId: b }));
  await call('/dashboard/overview' + q({ buildingId: b }));
  await call('/energy/summary' + q({ buildingId: b, period: 'monthly' }));
  await call('/energy/compare' + q({ buildingId: b, view: 'year' }));
  await call('/energy/end-uses' + q({ buildingId: b }));
  await call('/alerts' + q({ buildingId: b }));
  await call('/readings/latest' + q({ buildingId: b, limit: 20 }));
  await call('/asset-parameters' + q({ buildingId: b }));
  await call('/readings/availability' + q({ buildingId: b }));
  await call('/equipment-device-mappings' + q({ buildingId: b }));
  await call('/equipment-room-mappings' + q({ buildingId: b }));
  await call('/predicted-data/status' + q({ buildingId: b }));
  await call('/ingestion-keys' + q({ buildingId: b }));
  await call('/imports/columns');
  await call('/ai/status');
  await call('/ai/diagnose', {
    method: 'POST',
    body: { buildingId: b, scope: 'building', explain: false },
  });
}
if (floor) {
  await call(`/floors/${floor.id}`);
  await call(`/floors/${floor.id}/layout`);
}
if (room) await call(`/rooms/${room.id}`);
for (const [kind, item, entityType] of [
  ['devices', device, 'DEVICE'],
  ['equipments', equipment, 'EQUIPMENT'],
]) {
  if (!item) continue;
  await call(`/${kind}/${item.id}`);
  await call(`/${kind}/${item.id}/rooms`);
  await call(`/${kind}/${item.id}/parameters`);
  if (kind === 'equipments') await call(`/equipments/${item.id}/devices`);
  const range = await call(
    '/readings/range' + q({ buildingId: b, entityType, entityId: item.id }),
  );
  const to = range?.to ?? range?.max ?? new Date().toISOString();
  const from = new Date(new Date(to).getTime() - 7 * 86400000).toISOString();
  await call(
    '/readings' +
      q({
        buildingId: b,
        entityType,
        entityId: item.id,
        from,
        to,
        limit: 50,
        order: 'desc',
      }),
  );
  await call(
    '/readings/series' +
      q({
        buildingId: b,
        entityType,
        entityId: item.id,
        from,
        to,
        bucketSeconds: '3600',
      }),
  );
  await call('/ai/diagnose', {
    method: 'POST',
    body: {
      buildingId: b,
      scope: entityType === 'DEVICE' ? 'device' : 'equipment',
      entityId: item.id,
      explain: false,
    },
  });
}
if (role) await call(`/role-permissions/${role.id}`);
if (isSuper) await call('/role-permissions');
if (user) {
  await call(`/users/${user.id}`);
  await call(`/user-permissions/${user.id}`);
}
if (permission) await call(`/permissions/${permission.id}`);
if (parameter) await call(`/parameters/${parameter.id}`);
if (deviceType) await call(`/device-types/${deviceType.id}`);
if (equipmentType) await call(`/equipment-types/${equipmentType.id}`);
if (lighting) await call(`/lighting/${lighting.id}`);
if (installation) await call(`/lighting-installations/${installation.id}`);
if (sensor) await call(`/sensors/${sensor.id}`);
if (deployment) {
  await call(`/deployments/${deployment.id}`);
  await call(`/platform-configuration/${deployment.id}`);
}
if (drm) await call(`/device-room-mappings/${drm.id}`);

// ---------------------------------------------------------------- report
const colour = (status) =>
  status >= 500 || status === 0 || status === 404
    ? '\x1b[31m'
    : status >= 400
      ? '\x1b[33m'
      : '\x1b[32m';
console.log(
  `\nAPI check as ${me?.email} (${me?.role?.name}) against ${base}\n`,
);
for (const r of results) {
  console.log(
    `${colour(r.status)}${String(r.status || 'ERR').padEnd(4)}\x1b[0m ${r.method.padEnd(6)} ${r.path.padEnd(70)} ${String(r.ms).padStart(5)} ms  ${r.note}`,
  );
}
const broken = results.filter(
  (r) => r.status === 0 || r.status === 404 || r.status >= 500,
);
const denied = results.filter((r) => r.status === 401 || r.status === 403);
const invalid = results.filter((r) => r.status === 400);
console.log(
  `\n${results.length} calls · ${broken.length} broken (404/5xx) · ${denied.length} not permitted for this role · ${invalid.length} rejected input`,
);
process.exit(broken.length ? 1 : 0);
