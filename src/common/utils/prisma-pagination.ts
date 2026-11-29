import { PrismaService } from '../../prisma/prisma.service';

interface PaginatedQuery {
  skip: number;
  take: number;
  where?: any;
  orderBy?: any;
  include?: any;
  select?: any;
}

/**
 * Returns BOTH response shapes used across the API so every client keeps
 * working: `{ items, total, page, limit, totalPages }` and `{ data, meta }`.
 */
export async function prismaPaginate(
  prisma: PrismaService,
  model: any,
  query: PaginatedQuery,
) {
  const { where = {}, ...findManyQuery } = query;

  const [items, total] = await prisma.$transaction([
    model.findMany({ ...findManyQuery, where }),
    model.count({ where }),
  ]);

  const page = Math.floor(query.skip / query.take) + 1;
  const totalPages = Math.ceil(total / query.take);

  return {
    items,
    total,
    page,
    limit: query.take,
    totalPages,
    data: items,
    meta: {
      total,
      page,
      limit: query.take,
      totalPages,
      hasNext: page * query.take < total,
      hasPrevious: page > 1,
    },
  };
}
