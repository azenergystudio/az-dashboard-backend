import { PrismaClient } from '../../src/generated/prisma/client';
import fixture from './villa.fixture.json';

type Row = Record<string, any>;
const nowFields = new Set(['createdAt', 'updatedAt', 'loginAt', 'lastActivityAt']);
const dateFields = new Set(['recordedAt', 'startDate', 'endDate', 'expiresAt']);

function normalize(row: Row): any {
  const result: any = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === 'id') continue; // Let Prisma generate UUIDs.
    if (value === '__NOW__') result[key] = new Date();
    else if (typeof value === 'string' && (dateFields.has(key) || nowFields.has(key))) {
      result[key] = new Date(value.replace(' ', 'T') + (value.includes('T') ? '' : 'Z'));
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
      update: { name: row.name, email: row.email, phone: row.phone, address: row.address, isActive: row.isActive },
      create: normalize(row) as any,
    });
    remember(row.id, record.id);
  }

  const adminRole = await prisma.role.findUniqueOrThrow({ where: { name: 'ORGANIZATION_ADMIN' } });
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
    const data = normalize(row); data.organizationId = resolve(row.organizationId);
    const record = await prisma.building.upsert({
      where: { organizationId_name: { organizationId: data.organizationId, name: row.name } },
      update: { description: row.description, buildingType: row.buildingType, timezone: row.timezone, isActive: row.isActive },
      create: data as any,
    });
    remember(row.id, record.id);
  }

  for (const row of fixture.Floor as Row[]) {
    const data = normalize(row); data.buildingId = resolve(row.buildingId);
    const record = await prisma.floor.upsert({
      where: { seqNo: row.seqNo },
      update: { name: row.name, floorNumber: row.floorNumber, buildingId: data.buildingId },
      create: data as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.Room as Row[]) {
    const data = normalize(row); data.floorId = resolve(row.floorId);
    const record = await prisma.room.upsert({
      where: { seqNo: row.seqNo },
      update: { name: row.name, roomNumber: row.roomNumber, floorId: data.floorId },
      create: data as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.DeviceType as Row[]) {
    const record = await prisma.deviceType.upsert({
      where: { name: row.name },
      update: { description: row.description, isActive: row.isActive },
      create: normalize(row) as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.EquipmentType as Row[]) {
    const record = await prisma.equipmentType.upsert({
      where: { name: row.name },
      update: { description: row.description, isActive: row.isActive },
      create: normalize(row) as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.Equipment as Row[]) {
    const data = normalize(row);
    data.equipmentTypeId = resolve(row.equipmentTypeId);
    data.roomId = resolve(row.roomId);
    const record = await prisma.equipment.upsert({
      where: { seqNo: row.seqNo },
      update: { tag: row.tag, name: row.name, equipmentTypeId: data.equipmentTypeId, roomId: data.roomId, isActive: row.isActive },
      create: data as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.Device as Row[]) {
    const data = normalize(row);
    data.deviceTypeId = resolve(row.deviceTypeId);
    data.roomId = resolve(row.roomId);
    const record = await prisma.device.upsert({
      where: { seqNo: row.seqNo },
      update: { tag: row.tag, name: row.name, deviceTypeId: data.deviceTypeId, roomId: data.roomId, isActive: row.isActive },
      create: data as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.Parameter as Row[]) {
    const record = await prisma.parameter.upsert({
      where: { name: row.name },
      update: { unit: row.unit, description: row.description, isActive: row.isActive },
      create: normalize(row) as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.HistoryModel as Row[]) {
    const record = await prisma.historyModel.upsert({
      where: { name: row.name },
      update: { description: row.description, entityType: row.entityType, isActive: row.isActive },
      create: normalize(row) as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.HistoryModelParameter as Row[]) {
    const historyModelId = resolve(row.historyModelId)!;
    const parameterId = resolve(row.parameterId)!;
    const record = await prisma.historyModelParameter.upsert({
      where: { historyModelId_parameterId: { historyModelId, parameterId } },
      update: { displayOrder: row.displayOrder },
      create: { historyModelId, parameterId, displayOrder: row.displayOrder } as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.WeatherStation as Row[]) {
    const data = normalize(row);
    data.organizationId = resolve(row.organizationId);
    data.buildingId = resolve(row.buildingId);
    const record = await prisma.weatherStation.upsert({
      where: { name: row.name },
      update: { sourceName: row.sourceName, sourceFile: row.sourceFile, organizationId: data.organizationId, buildingId: data.buildingId, isActive: row.isActive },
      create: data as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.EnergyEndUse as Row[]) {
    const record = await prisma.energyEndUse.upsert({
      where: { name: row.name },
      update: { description: row.description, unit: row.unit, isActive: row.isActive },
      create: normalize(row) as any,
    }); remember(row.id, record.id);
  }

  for (const row of fixture.EnergyScenario as Row[]) {
    const data = normalize(row);
    data.organizationId = resolve(row.organizationId);
    data.buildingId = resolve(row.buildingId);
    const record = await prisma.energyScenario.upsert({
      where: { buildingId_name: { buildingId: data.buildingId, name: row.name } },
      update: { scenarioType: row.scenarioType, description: row.description, organizationId: data.organizationId, startDate: data.startDate, endDate: data.endDate, isActive: row.isActive },
      create: data as any,
    }); remember(row.id, record.id);
  }

  const telemetry = (fixture.TelemetryReading as Row[]).map((row) => {
    const data = normalize(row);
    data.deviceId = resolve(row.deviceId); data.equipmentId = resolve(row.equipmentId); data.parameterId = resolve(row.parameterId);
    return data;
  });
  for (let i = 0; i < telemetry.length; i += 500) {
    await prisma.telemetryReading.createMany({ data: telemetry.slice(i, i + 500) as any, skipDuplicates: true });
  }

  const weather = (fixture.WeatherReading as Row[]).map((row) => {
    const data = normalize(row);
    data.weatherStationId = resolve(row.weatherStationId); data.parameterId = resolve(row.parameterId);
    return data;
  });
  for (let i = 0; i < weather.length; i += 500) {
    await prisma.weatherReading.createMany({ data: weather.slice(i, i + 500) as any, skipDuplicates: true });
  }

  const results = (fixture.EnergyScenarioResult as Row[]).map((row) => {
    const data = normalize(row);
    data.scenarioId = resolve(row.scenarioId); data.endUseId = resolve(row.endUseId);
    return data;
  });
  for (let i = 0; i < results.length; i += 500) {
    await prisma.energyScenarioResult.createMany({ data: results.slice(i, i + 500) as any, skipDuplicates: true });
  }

  console.log(`✅ Villa fixture seeded: ${telemetry.length} telemetry, ${weather.length} weather, ${results.length} scenario records`);
}
