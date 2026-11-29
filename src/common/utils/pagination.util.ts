// common/utils/pagination.util.ts

/**
 * Returns BOTH response shapes used across the API:
 * `{ data, meta }` and `{ items, total, page, limit, totalPages }`.
 */
export function paginate<T>(
  data: T[],
  total: number,
  page: number,
  limit: number,
) {
  const totalPages = Math.ceil(total / limit);
  return {
    data,
    items: data,
    total,
    page,
    limit,
    totalPages,
    meta: {
      total,
      page,
      limit,
      totalPages,
      hasNext: page * limit < total,
      hasPrevious: page > 1,
    },
  };
}
