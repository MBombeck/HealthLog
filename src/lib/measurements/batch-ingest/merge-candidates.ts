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
 * `LATERAL` with the instant range keeps the plan a walk of the natural
 * identity index per reading, also for an account without statistics. A row
 * within reach of two readings comes back twice; the caller only asks whether
 * one matches.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  MEASURED_AT_TOLERANCE_MS,
  type MergeCandidate,
} from "@/lib/measurements/cross-source-merge";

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
      m.type::text AS "type",
      m.source::text AS "source",
      m.value AS "value",
      m.measured_at AS "measuredAt"
    FROM unnest(
      ${probes.map((p) => p.type)}::text[],
      ${probes.map((p) => p.source)}::text[],
      ${at(-MEASURED_AT_TOLERANCE_MS)}::text[],
      ${at(MEASURED_AT_TOLERANCE_MS)}::text[]
    ) AS p(type, source, from_at, to_at)
    CROSS JOIN LATERAL (
      SELECT c.type, c.source, c.value, c.measured_at
      FROM measurements c
      WHERE c.user_id = ${userId}
        AND c.type = p.type::measurement_type
        AND c.source = p.source::measurement_source
        AND c.measured_at >= p.from_at::timestamp(3)
        AND c.measured_at <= p.to_at::timestamp(3)
        AND c.deleted_at IS NULL
    ) m
  `;
}
