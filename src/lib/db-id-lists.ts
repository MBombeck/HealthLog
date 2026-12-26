/**
 * Writes and reads keyed on a list of row ids whose length follows the data.
 *
 * Postgres takes at most 32,767 bind parameters in one statement, and Prisma
 * sends every element of an `in` or `notIn` list as its own parameter. It
 * splits an oversized list into several statements for the simplest shapes
 * only: one `in` list on `findMany`, `updateMany` or `deleteMany` beside plain
 * equality filters. Add a `notIn`, a `not`, an `orderBy`, a `count` or a
 * nested `AND` and the same list is refused with "The query parameter limit
 * supported by your database is exceeded", and `findFirst` over a split list
 * can return the wrong answer. A fold of one day with 38,000 heart-rate
 * samples sent its sample ids with a `notIn` beside them, so a day past the
 * limit failed on every run and kept its raw rows (#2224).
 *
 * So a write keyed on such a list goes through here: the list is cut into
 * chunks well below the limit, each chunk is one statement, and the counts
 * add up. Inside a transaction the chunks commit or roll back together. A
 * list that is bounded by construction (the 24 hourly slots of a day, the
 * segments of one sleep session) does not need it.
 */

/** Ids per statement: far below the limit, whatever else the filter binds. */
export const ID_LIST_CHUNK_SIZE = 5_000;

/** `ids` in order, cut into chunks of at most `size`. Pure. */
export function idChunks<T>(
  ids: readonly T[],
  size: number = ID_LIST_CHUNK_SIZE,
): T[][] {
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError("id chunk size must be a positive integer");
  }
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/**
 * Run a `deleteMany` / `updateMany` once per chunk of `ids` and return the
 * total count. Chunks run one after another, so a transaction client is safe
 * to use in `run`. No statement for an empty list.
 */
export async function countOverIdChunks<T>(
  ids: readonly T[],
  run: (chunk: T[]) => Promise<{ count: number }>,
  size: number = ID_LIST_CHUNK_SIZE,
): Promise<number> {
  let total = 0;
  for (const chunk of idChunks(ids, size)) total += (await run(chunk)).count;
  return total;
}

/** Run a `findMany` once per chunk of `ids` and concatenate the rows. */
export async function findOverIdChunks<T, R>(
  ids: readonly T[],
  run: (chunk: T[]) => Promise<R[]>,
  size: number = ID_LIST_CHUNK_SIZE,
): Promise<R[]> {
  const out: R[] = [];
  for (const chunk of idChunks(ids, size)) out.push(...(await run(chunk)));
  return out;
}
