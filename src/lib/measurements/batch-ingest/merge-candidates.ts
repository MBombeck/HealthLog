/**
 * The live rows a batch's readings may be the mirror of: the same type from
 * the opposite source within the tolerance of each reading's instant.
 *
 * One statement of one shape, whatever the number of readings. As a Prisma
 * `OR` with a branch per reading, every batch length was a query shape of its
 * own, and the client keeps the compiled plan of each: about 0.8 MB per
 * length, so a phone re-sending its history in pages of varying length filled
 * the heap until the server stopped (#2174).
 *
 * Each reading walks its own two seconds of the live index
 * (`liveTypeDescent`). A row within reach of two readings comes back twice;
 * the caller only asks whether one matches.
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  MEASURED_AT_TOLERANCE_MS,
  type MergeCandidate,
} from "@/lib/measurements/cross-source-merge";
import { liveTypeDescent } from "@/lib/measurements/live-type-descent";

export async function readMergeCandidates(
  db: Pick<PrismaClient, "$queryRaw">,
  userId: string,
  probes: ReadonlyArray<Pick<MergeCandidate, "type" | "source" | "measuredAt">>,
): Promise<MergeCandidate[]> {
  if (probes.length === 0) return [];
  const at = (offset: number) =>
    probes.map((p) => new Date(p.measuredAt.getTime() + offset).toISOString());
  return db.$queryRaw<MergeCandidate[]>`
    SELECT
      c.type::text AS "type",
      c.source::text AS "source",
      c.value AS "value",
      c.measured_at AS "measuredAt"
    FROM unnest(
      ${probes.map((p) => p.type)}::text[],
      ${probes.map((p) => p.source)}::text[],
      ${at(-MEASURED_AT_TOLERANCE_MS)}::text[],
      ${at(MEASURED_AT_TOLERANCE_MS)}::text[]
    ) AS p(type, source, from_at, to_at)
    CROSS JOIN LATERAL (
      SELECT m.type, m.source, m.value, m.measured_at
      FROM measurements m
      ${liveTypeDescent(
        userId,
        Prisma.sql`p.type::measurement_type`,
        "newest",
        Prisma.sql`p.from_at::timestamp(3)`,
        Prisma.sql`p.to_at::timestamp(3)`,
      )}
    ) c
    WHERE c.source::text = p.source
  `;
}
