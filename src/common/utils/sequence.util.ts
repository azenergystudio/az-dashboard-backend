// common/utils/sequence.util.ts

import { PrismaService } from 'src/prisma/prisma.service';

/**
 * Next value for a model's unique `seqNo` column.
 * Accepts the PrismaService or a transaction client (`tx`) so bulk imports can
 * allocate numbers inside one transaction.
 */
export async function getNextSeqNo(
  prisma: PrismaService | any,
  model: keyof PrismaService | string,
): Promise<number> {
  const last = await (prisma[model] as any).findFirst({
    orderBy: {
      seqNo: 'desc',
    },
    select: { seqNo: true },
  });

  return (last?.seqNo ?? 0) + 1;
}
