const MAX_PAGE_SIZE = 100;

/**
 * One page of a list. Reads `page` and `pageSize` from the query string and runs
 * the two queries; every paged endpoint answers `{ rows, total, page, pageSize }`.
 *
 *   paginate(query, { count: () => …, find: ({ skip, take }) => … })
 */
export async function paginate(query, { count, find }) {
  const whole = (value, fallback) => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
  const pageSize = Math.min(whole(query.pageSize, 20), MAX_PAGE_SIZE);
  const page = Math.min(whole(query.page, 1), 1_000_000);
  const [total, rows] = await Promise.all([count(), find({ skip: (page - 1) * pageSize, take: pageSize })]);
  return { rows, total, page, pageSize };
}
