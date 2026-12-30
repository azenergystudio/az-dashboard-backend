/**
 * Canonical CSV columns for structure imports. Headers in uploaded files are
 * matched case- and punctuation-insensitively, and the aliases below are
 * accepted too ("Building Name", "building", "BuildingName" → building_name).
 */
export const IMPORT_LEVELS = [
  'organization',
  'building',
  'floor',
  'room',
  'device',
  'equipment',
  'sensor',
  'lighting',
] as const;

/** Levels that hang off a room (siblings, not a chain). */
export const ROOM_CHILD_LEVELS: ImportLevel[] = [
  'device',
  'equipment',
  'sensor',
  'lighting',
];
export type ImportLevel = (typeof IMPORT_LEVELS)[number];

export const IMPORT_SCOPES = [
  'hierarchy',
  'organizations',
  'buildings',
  'floors',
  'rooms',
  'devices',
  'equipment',
  'sensors',
  'lighting-installations',
  // Shared catalogs (no organization / building):
  'device-types',
  'equipment-types',
  'parameters',
  'lighting',
] as const;

export const CATALOG_SCOPES = [
  'device-types',
  'equipment-types',
  'parameters',
  'lighting',
] as const;
export type CatalogScope = (typeof CATALOG_SCOPES)[number];
export type ImportScope = (typeof IMPORT_SCOPES)[number];

/** Deepest level each scope may create. */
export const SCOPE_TARGET: Record<ImportScope, ImportLevel | null> = {
  hierarchy: null,
  organizations: 'organization',
  buildings: 'building',
  floors: 'floor',
  rooms: 'room',
  devices: 'device',
  equipment: 'equipment',
  sensors: 'sensor',
  'lighting-installations': 'lighting',
  'device-types': null,
  'equipment-types': null,
  parameters: null,
  lighting: null,
};

export const COLUMNS: Record<
  string,
  { level: ImportLevel; aliases: string[] }
> = {
  organization_name: {
    level: 'organization',
    aliases: [
      'organization',
      'organisation',
      'organisationname',
      'org',
      'orgname',
      'client',
    ],
  },
  organization_email: {
    level: 'organization',
    aliases: ['organisationemail', 'orgemail'],
  },
  organization_phone: {
    level: 'organization',
    aliases: ['organisationphone', 'orgphone'],
  },
  organization_address: {
    level: 'organization',
    aliases: ['organisationaddress', 'orgaddress'],
  },

  building_name: { level: 'building', aliases: ['building', 'buildingname'] },
  building_type: { level: 'building', aliases: ['buildingtype', 'type'] },
  building_description: { level: 'building', aliases: ['buildingdescription'] },
  gross_floor_area: {
    level: 'building',
    aliases: ['grossfloorarea', 'gfa', 'buildinggrossfloorarea'],
  },
  net_floor_area: { level: 'building', aliases: ['netfloorarea', 'nfa'] },
  latitude: { level: 'building', aliases: ['lat'] },
  longitude: { level: 'building', aliases: ['lng', 'lon', 'long'] },
  timezone: { level: 'building', aliases: ['timezone', 'tz'] },
  /** Leasable / tenant area (GLA), m². */
  tenant_area: {
    level: 'building',
    aliases: ['tenantarea', 'gla', 'grossleasablearea', 'leasablearea'],
  },
  /** Landlord / common area, m². */
  landlord_area: { level: 'building', aliases: ['landlordarea', 'commonarea'] },

  floor_name: { level: 'floor', aliases: ['floor', 'floorname'] },
  floor_number: {
    level: 'floor',
    aliases: ['floornumber', 'floorno', 'level', 'levelnumber'],
  },
  floor_area: { level: 'floor', aliases: ['floorarea', 'floorgrossfloorarea'] },

  room_number: {
    level: 'room',
    aliases: ['roomnumber', 'roomno', 'roomcode', 'roomid'],
  },
  room_name: { level: 'room', aliases: ['room', 'roomname'] },
  /** Room floor area, m². */
  room_area: { level: 'room', aliases: ['roomarea', 'roomfloorarea'] },

  device_tag: { level: 'device', aliases: ['devicetag', 'device', 'tag'] },
  device_name: { level: 'device', aliases: ['devicename'] },
  device_type: { level: 'device', aliases: ['devicetype', 'devicetypename'] },
  device_manufacturer: {
    level: 'device',
    aliases: ['devicemanufacturer', 'manufacturer'],
  },
  device_model: { level: 'device', aliases: ['devicemodel', 'model'] },
  device_serial_number: {
    level: 'device',
    aliases: ['deviceserialnumber', 'serialnumber', 'serial'],
  },
  device_protocol: { level: 'device', aliases: ['deviceprotocol', 'protocol'] },
  device_ip_address: {
    level: 'device',
    aliases: ['deviceipaddress', 'ipaddress', 'ip'],
  },
  /** Room numbers the device ALSO serves, separated by ";" (same building). */
  device_connected_rooms: {
    level: 'device',
    aliases: ['deviceconnectedrooms', 'connectedrooms', 'servesrooms'],
  },
  /** Tag of the meter this device is a sub-meter of (same building). */
  device_parent_tag: {
    level: 'device',
    aliases: [
      'deviceparenttag',
      'parentmeter',
      'parentdevice',
      'parentmetertag',
    ],
  },

  equipment_tag: { level: 'equipment', aliases: ['equipmenttag', 'equipment'] },
  equipment_name: { level: 'equipment', aliases: ['equipmentname'] },
  equipment_type: {
    level: 'equipment',
    aliases: ['equipmenttype', 'equipmenttypename'],
  },
  equipment_manufacturer: {
    level: 'equipment',
    aliases: ['equipmentmanufacturer'],
  },
  equipment_model: { level: 'equipment', aliases: ['equipmentmodel'] },
  /** HVAC (default) or Other — which equipment page the item is listed on. */
  equipment_category: {
    level: 'equipment',
    aliases: ['equipmentcategory', 'equipmentgroup', 'equipmentkind'],
  },
  equipment_serial_number: {
    level: 'equipment',
    aliases: ['equipmentserialnumber'],
  },
  equipment_connected_rooms: {
    level: 'equipment',
    aliases: ['equipmentconnectedrooms'],
  },
  /** Device (meter) tags attached to the equipment, separated by ";" (same building). */
  equipment_meters: {
    level: 'equipment',
    aliases: [
      'equipmentmeters',
      'equipmentdevices',
      'attacheddevices',
      'meteredby',
    ],
  },

  sensor_tag: { level: 'sensor', aliases: ['sensortag', 'sensor'] },
  sensor_name: { level: 'sensor', aliases: ['sensorname'] },
  sensor_type: { level: 'sensor', aliases: ['sensortype'] },
  sensor_unit: { level: 'sensor', aliases: ['sensorunit'] },

  /** Tag of a fitting in the Lighting catalog, e.g. "L1". */
  lighting_tag: {
    level: 'lighting',
    aliases: ['lightingtag', 'fitting', 'fittingtag', 'luminaire', 'lighttag'],
  },
  /** Name of a fitting in the Lighting catalog (instead of its tag). */
  lighting_name: { level: 'lighting', aliases: ['lightingname', 'fittingname', 'lightingtypename'] },
  /** Own tag of the installation (data files use it); default "<type tag>-<room number>". */
  lighting_install_tag: {
    level: 'lighting',
    aliases: ['lightinginstalltag', 'lightinginstallationtag', 'installationtag', 'fixturetag'],
  },
  /** Name of the installation (optional). */
  lighting_install_name: {
    level: 'lighting',
    aliases: ['lightinginstallname', 'lightinginstallationname', 'fixturename'],
  },
  lighting_quantity: {
    level: 'lighting',
    aliases: ['lightingquantity', 'quantity', 'qty', 'fittings'],
  },
};

/** Columns for catalog imports (shared by all organizations). */
export const CATALOG_COLUMNS: Record<
  CatalogScope,
  { key: string; required: boolean; aliases: string[] }[]
> = {
  'device-types': [
    {
      key: 'name',
      required: true,
      aliases: ['devicetype', 'type', 'devicetypename'],
    },
    { key: 'description', required: false, aliases: [] },
  ],
  'equipment-types': [
    {
      key: 'name',
      required: true,
      aliases: ['equipmenttype', 'type', 'equipmenttypename'],
    },
    { key: 'description', required: false, aliases: [] },
  ],
  parameters: [
    { key: 'name', required: true, aliases: ['parameter', 'parametername'] },
    { key: 'unit', required: false, aliases: ['units', 'uom'] },
    { key: 'description', required: false, aliases: [] },
  ],
  lighting: [
    { key: 'tag', required: true, aliases: ['lightingtag', 'fitting', 'code'] },
    { key: 'name', required: true, aliases: ['lightingname', 'fittingname'] },
    {
      key: 'wattage',
      required: true,
      aliases: ['watts', 'watt', 'power', 'w'],
    },
    { key: 'manufacturer', required: false, aliases: [] },
    { key: 'model', required: false, aliases: [] },
  ],
};

export function normalizeCatalogRow(
  scope: CatalogScope,
  row: Record<string, unknown>,
) {
  const result: Record<string, string> = {};
  for (const [header, value] of Object.entries(row ?? {})) {
    const key = squash(header);
    const column = CATALOG_COLUMNS[scope].find(
      (c) => squash(c.key) === key || c.aliases.includes(key),
    );
    if (!column) continue;
    const text =
      value === null || value === undefined ? '' : String(value).trim();
    if (text !== '' || !(column.key in result)) result[column.key] = text;
  }
  return result;
}

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

const ALIAS_INDEX = new Map<string, string>();
for (const [canonical, { aliases }] of Object.entries(COLUMNS)) {
  ALIAS_INDEX.set(squash(canonical), canonical);
  for (const alias of aliases)
    if (!ALIAS_INDEX.has(alias)) ALIAS_INDEX.set(alias, canonical);
}

export function canonicalColumn(header: string): string | null {
  return ALIAS_INDEX.get(squash(header)) ?? null;
}

/** Maps a raw row to canonical keys and trims values; unknown columns are dropped. */
export function normalizeRow(
  row: Record<string, unknown>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(row ?? {})) {
    const canonical = canonicalColumn(key);
    if (!canonical) continue;
    const text =
      value === null || value === undefined ? '' : String(value).trim();
    if (text !== '' || !(canonical in result)) result[canonical] = text;
  }
  return result;
}
