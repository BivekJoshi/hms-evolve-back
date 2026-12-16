const MAX_PAGE_SIZE = 100;

/**
 * One page of a list. Reads `page` and `pageSize` from the query string and runs
 * the two queries; every paged endpoint answers `{ rows, total, page, pageSize }`.
 *
 *   paginate(query, { count: () => …, find: ({ skip, take }) => … })
 *
 * Without `count`, `find` answers `{ rows, total }` itself.
 */
export async function paginate(query, { count, find }) {
  const whole = (value, fallback) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
  const pageSize = Math.min(whole(query.pageSize, 20), MAX_PAGE_SIZE);
  const page = Math.min(whole(query.page, 1), 1_000_000);
  const range = { skip: (page - 1) * pageSize, take: pageSize };
  if (!count) return { ...(await find(range)), page, pageSize };
  const [total, rows] = await Promise.all([count(), find(range)]);
  return { rows, total, page, pageSize };
}
