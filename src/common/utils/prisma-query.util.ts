import { ListQueryDto } from '../dto/list-query.dto';

/** Never sortable: sorting by a secret leaks its order (e.g. password hashes). */
const SECRET_FIELDS = /(password|hash|token|secret|key|salt|otp|logo)/i;
/** Sort field from the query: a plain field name, not a secret, else createdAt. */
export function safeSortField(field?: string | null) {
  return field && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(field) && !SECRET_FIELDS.test(field) ? field : 'createdAt';
}

export function buildPrismaQuery(
  query: ListQueryDto,
  searchableFields: string[] = [],
) {
  const where: Record<string, any> = {};

  if (query.search && searchableFields.length) {
    where.OR = searchableFields.map((field) => ({
      [field]: {
        contains: query.search,
        mode: 'insensitive',
      },
    }));
  }

  return {
    skip: (query.page - 1) * query.limit,
    take: query.limit,
    where,
    orderBy: {
      [safeSortField(query.sortBy)]: query.order,
    },
  };
}
