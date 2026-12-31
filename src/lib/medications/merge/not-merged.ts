/**
 * A merged Apple Health medication (#2247) is still a row of `medications`,
 * hidden while the merge exists. Every read that lists, counts or opens a
 * medication carries this filter; `medication-merge-read-guard.test.ts` holds
 * them to it.
 */
export const NOT_MERGED_AWAY = { mergedInto: { is: null } } as const;

/** The same for rows that reach their medication through a relation. */
export const OF_VISIBLE_MEDICATION = { medication: NOT_MERGED_AWAY } as const;
