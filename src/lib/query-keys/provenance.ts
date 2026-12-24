/**
 * Query keys — the source-provenance reads (#1204), under the
 * `["measurements"]` prefix because they list the same readings.
 * Part of the centralized factory; aggregated in `./index.ts`.
 */
export const provenanceKeys = {
  provenanceDay: (type: string, date: string) =>
    ["measurements", "provenance-day", type, date] as const,
  provenanceCompare: (opts: {
    type: string;
    from: string;
    to: string;
    a?: string;
    b?: string;
  }) => ["measurements", "provenance-compare", opts] as const,
};
