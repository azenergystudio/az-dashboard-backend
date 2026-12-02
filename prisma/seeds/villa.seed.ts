import { PrismaClient } from '../../src/generated/prisma/client';
import fixture from './villa.fixture.json';

type Row = Record<string, any>;
const nowFields = new Set([
  'createdAt',
  'updatedAt',
  'loginAt',
  'lastActivityAt',
]);
const dateFields = new Set(['recordedAt', 'startDate', 'endDate', 'expiresAt']);

function normalize(row: Row): any {
  const result: any = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === 'id') continue; // Let Prisma generate UUIDs.
    if (value === '__NOW__') result[key] = new Date();
    else if (
      typeof value === 'string' &&
      (dateFields.has(key) || nowFields.has(key))
    ) {
      result[key] = new Date(
        value.replace(' ', 'T') + (value.includes('T') ? '' : 'Z'),
      );
    } else result[key] = value;
  }
  return result;
}

export async function seedVilla(prisma: PrismaClient) {
  console.log('🏡 Seeding Villa fixture (UUID primary keys)...');

  // The fixture's old IDs are temporary lookup keys only; actual DB IDs are generated.
  const ids = new Map<string, string>();
  const remember = (oldId: string, newId: string) => ids.set(oldId, newId);
  const resolve = (oldId: string | null | undefined) => {
    if (oldId == null) return oldId;
    const newId = ids.get(oldId);
    if (!newId) throw new Error(`Villa seed dependency not found: ${oldId}`);
    return newId;
  };

  for (const row of fixture.Role as Row[]) {
    const record = await prisma.role.upsert({
      where: { name: row.name },
      update: { description: row.description, isActive: row.isActive },
      create: normalize(row) as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.Organization as Row[]) {
    const record = await prisma.organization.upsert({
      where: { slug: row.slug },
      update: {
        name: row.name,
        email: row.email,
        phone: row.phone,
        address: row.address,
        isActive: row.isActive,
      },
      create: normalize(row) as any,
    });
    remember(row.id, record.id);
  }

  const adminRole = await prisma.role.findUniqueOrThrow({
    where: { name: 'ORGANIZATION_ADMIN' },
  });
  const organizationId = resolve('org_villa_test');
  await prisma.user.upsert({
    where: { email: 'villa-admin@azenergy.local' },
    update: { roleId: adminRole.id, organizationId, isActive: true },
    create: {
      seqNo: 990001,
      name: 'Villa Test Admin',
      email: 'villa-admin@azenergy.local',
      password: await (await import('bcrypt')).hash('AzEnergyTest@2026', 10),
      roleId: adminRole.id,
      organizationId,
      isActive: true,
    } as any,
  });

  for (const row of fixture.Building as Row[]) {
    const data = normalize(row);
    data.organizationId = resolve(row.organizationId);
    const record = await prisma.building.upsert({
      where: {
        organizationId_name: {
          organizationId: data.organizationId,
          name: row.name,
        },
      },
      update: {
        description: row.description,
        buildingType: row.buildingType,
        timezone: row.timezone,
        isActive: row.isActive,
      },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.Floor as Row[]) {
    const data = normalize(row);
    data.buildingId = resolve(row.buildingId);
    const record = await prisma.floor.upsert({
      where: { seqNo: row.seqNo },
      update: {
        name: row.name,
        floorNumber: row.floorNumber,
        buildingId: data.buildingId,
      },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.Room as Row[]) {
    const data = normalize(row);
    data.floorId = resolve(row.floorId);
    const record = await prisma.room.upsert({
      where: { seqNo: row.seqNo },
      update: {
        name: row.name,
        roomNumber: row.roomNumber,
        floorId: data.floorId,
      },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.DeviceType as Row[]) {
    const record = await prisma.deviceType.upsert({
      where: { name: row.name },
      update: { description: row.description, isActive: row.isActive },
      create: normalize(row) as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.EquipmentType as Row[]) {
    const record = await prisma.equipmentType.upsert({
      where: { name: row.name },
      update: { description: row.description, isActive: row.isActive },
      create: normalize(row) as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.Equipment as Row[]) {
    const data = normalize(row);
    data.equipmentTypeId = resolve(row.equipmentTypeId);
    data.roomId = resolve(row.roomId);
    const record = await prisma.equipment.upsert({
      where: { seqNo: row.seqNo },
      update: {
        tag: row.tag,
        name: row.name,
        equipmentTypeId: data.equipmentTypeId,
        roomId: data.roomId,
        isActive: row.isActive,
      },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.Device as Row[]) {
    const data = normalize(row);
    data.deviceTypeId = resolve(row.deviceTypeId);
    data.roomId = resolve(row.roomId);
    const record = await prisma.device.upsert({
      where: { seqNo: row.seqNo },
      update: {
        tag: row.tag,
        name: row.name,
        deviceTypeId: data.deviceTypeId,
        roomId: data.roomId,
        isActive: row.isActive,
      },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.Parameter as Row[]) {
    const record = await prisma.parameter.upsert({
      where: { name: row.name },
      update: {
        unit: row.unit,
        description: row.description,
        isActive: row.isActive,
      },
      create: normalize(row) as any,
    });
    remember(row.id, record.id);
  }

  // Parameter templates (the fixture still calls them HistoryModel).
  const templateNames: Record<string, string> = {
    'FCU Telemetry': 'FCU parameters',
    'VRF Outdoor Unit Telemetry': 'VRF outdoor unit parameters',
    'Room Energy Telemetry': 'Room energy meter parameters',
  };
  for (const row of fixture.HistoryModel as Row[]) {
    const name = templateNames[row.name] ?? row.name;
    const record = await prisma.parameterTemplate.upsert({
      where: { name },
      update: {
        description: row.description,
        entityType: row.entityType,
        isActive: row.isActive,
      },
      create: { ...(normalize(row) as any), name },
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.HistoryModelParameter as Row[]) {
    const templateId = resolve(row.historyModelId)!;
    const parameterId = resolve(row.parameterId)!;
    const record = await prisma.parameterTemplateItem.upsert({
      where: { templateId_parameterId: { templateId, parameterId } },
      update: { displayOrder: row.displayOrder },
      create: {
        templateId,
        parameterId,
        displayOrder: row.displayOrder,
      } as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.WeatherStation as Row[]) {
    const data = normalize(row);
    data.organizationId = resolve(row.organizationId);
    data.buildingId = resolve(row.buildingId);
    const record = await prisma.weatherStation.upsert({
      where: { name: row.name },
      update: {
        sourceName: row.sourceName,
        sourceFile: row.sourceFile,
        organizationId: data.organizationId,
        buildingId: data.buildingId,
        isActive: row.isActive,
      },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.EnergyEndUse as Row[]) {
    const record = await prisma.energyEndUse.upsert({
      where: { name: row.name },
      update: {
        description: row.description,
        unit: row.unit,
        isActive: row.isActive,
      },
      create: normalize(row) as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.EnergyScenario as Row[]) {
    const data = normalize(row);
    data.organizationId = resolve(row.organizationId);
    data.buildingId = resolve(row.buildingId);
    const record = await prisma.energyScenario.upsert({
      where: {
        buildingId_name: { buildingId: data.buildingId, name: row.name },
      },
      update: {
        scenarioType: row.scenarioType,
        description: row.description,
        organizationId: data.organizationId,
        startDate: data.startDate,
        endDate: data.endDate,
        isActive: row.isActive,
      },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  // Sample values are predicted (model) data → PredictedData table.
  const villaBuildingId = resolve((fixture.Building as Row[])[0].id)!;
  const predicted = (fixture.TelemetryReading as Row[]).map((row) => {
    const deviceId = resolve(row.deviceId) ?? null;
    const equipmentId = resolve(row.equipmentId) ?? null;
    return {
      buildingId: villaBuildingId,
      entityType: row.entityType,
      entityId: (deviceId ?? equipmentId)!,
      deviceId,
      equipmentId,
      parameterId: resolve(row.parameterId)!,
      recordedAt:
        row.recordedAt === '__NOW__' ? new Date() : new Date(row.recordedAt),
      value: Number(row.value),
      source: row.source ?? 'IMPORT',
    };
  });
  for (let i = 0; i < predicted.length; i += 500) {
    await prisma.predictedData.createMany({
      data: predicted.slice(i, i + 500) as any,
      skipDuplicates: true,
    });
  }
  // Latest predicted value per item + parameter, and the item ↔ parameter mapping.
  await prisma.$executeRaw`
    INSERT INTO "LatestValue" ("id", "buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "kind", "value", "quality", "source", "recordedAt", "updatedAt")
    SELECT DISTINCT ON (t."entityId", t."parameterId")
           'lv_' || t."entityId" || '_' || t."parameterId" || '_PREDICTED', t."buildingId", t."entityType", t."entityId", t."deviceId", t."equipmentId",
           t."parameterId", 'PREDICTED', t."value", NULL, t."source", t."recordedAt", NOW()
    FROM "PredictedData" t WHERE t."buildingId" = ${villaBuildingId}
    ORDER BY t."entityId", t."parameterId", t."recordedAt" DESC
    ON CONFLICT ("entityId", "parameterId", "kind") DO NOTHING`;
  await prisma.$executeRaw`
    INSERT INTO "AssetParameter" ("id", "entityType", "deviceId", "equipmentId", "parameterId", "isEnergyMeter", "updatedAt")
    SELECT DISTINCT 'ap_' || md5(COALESCE(t."deviceId", '') || COALESCE(t."equipmentId", '') || t."parameterId"),
           t."entityType", t."deviceId", t."equipmentId", t."parameterId", (p."unit" ILIKE 'kw' AND p."name" ~* '(electric|power)'), NOW()
    FROM "PredictedData" t JOIN "Parameter" p ON p."id" = t."parameterId"
    WHERE t."buildingId" = ${villaBuildingId}
    ON CONFLICT DO NOTHING`;

  const weather = (fixture.WeatherReading as Row[]).map((row) => {
    const data = normalize(row);
    data.weatherStationId = resolve(row.weatherStationId);
    data.parameterId = resolve(row.parameterId);
    return data;
  });
  for (let i = 0; i < weather.length; i += 500) {
    await prisma.weatherReading.createMany({
      data: weather.slice(i, i + 500) as any,
      skipDuplicates: true,
    });
  }

  const results = (fixture.EnergyScenarioResult as Row[]).map((row) => {
    const data = normalize(row);
    data.scenarioId = resolve(row.scenarioId);
    data.endUseId = resolve(row.endUseId);
    return data;
  });
  for (let i = 0; i < results.length; i += 500) {
    await prisma.energyScenarioResult.createMany({
      data: results.slice(i, i + 500) as any,
      skipDuplicates: true,
    });
  }

  console.log(
    `✅ Villa fixture seeded: ${predicted.length} predicted values, ${weather.length} weather, ${results.length} scenario records`,
  );
}
