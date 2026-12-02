import * as bcrypt from 'bcrypt';
import { PrismaClient } from '../../src/generated/prisma/client';
import { ROLES } from './constants';

export async function seedSuperAdmin(prisma: PrismaClient) {
  const role = await prisma.role.findUnique({
    where: {
      name: ROLES.SUPER_ADMIN,
    },
  });

  if (!role) {
    throw new Error('SUPER_ADMIN role not found');
  }
  const email = process.env.SUPER_ADMIN_EMAIL || 'admin@azes.com';
  // Set SUPER_ADMIN_PASSWORD on any server reachable from the internet.

  const hashedPassword = await bcrypt.hash(process.env.SUPER_ADMIN_PASSWORD || 'Admin@123', 12);

  await prisma.user.upsert({
    where: {
      email,
    },

    update: {
      roleId: role.id,
      password: hashedPassword,
    },

    create: {
      seqNo: 1,
      name: 'Super Admin',
      email,
      password: hashedPassword,
      roleId: role.id,
    },
  });

  console.log('✅ Super Admin Seeded');
}
