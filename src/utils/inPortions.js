/** One statement of the database takes about 32,000 values, so many rows are written in portions. */
const PORTION = 1000;

export async function inPortions(rows, write) {
  for (let from = 0; from < rows.length; from += PORTION) await write(rows.slice(from, from + PORTION));
}
