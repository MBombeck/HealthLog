/**
 * A provider's reading replaces the copy its own app left in Apple Health.
 *
 * The Apple Health batch leaves a sample out when the direct integration
 * already delivered the reading (`batch-ingest/write-measurements.ts`). When
 * the phone was faster the copy is stored first, and the provider's row would
 * stand beside it. So every provider write looks for such a copy: an
 * `APPLE_HEALTH` row whose stored origin names that provider's app, at the
 * same time with the same shown value. One row stays, the direct one, which
 * the skip spans (`healthkit-skip-periods.ts`) and the source ranking read.
 *
 * The copy is tombstoned, not marked as the person's deletion
 * (`deletedByPersonAt`), nor as Apple Health's. The phone sending it again is
 * answered `duplicate` while the direct reading stands.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  INTEGRATION_BUNDLES,
  LEFT_OUT_BY_APP,
} from "@/lib/integrations/direct-integrations";
import { MEASURED_AT_TOLERANCE_MS } from "@/lib/measurements/cross-source-merge";
import { findSameReadings, sameShownValue } from "./same-reading";

/**
 * Retire the Apple Health copies of what `connection` holds between `from`
 * and `to`. Returns how many went. The caller's own tail refolds the days:
 * a copy lies within two seconds of the reading that was written.
 */
export async function retireRelayedCopies(
  userId: string,
  connection: string,
  written: { types: Iterable<MeasurementType>; from: Date; to: Date },
): Promise<number> {
  const integration = INTEGRATION_BUNDLES.find(
    (i) => i.connection === connection,
  );
  const types = [...new Set(written.types)].filter(
    // A night is ranked per source, not matched sample by sample.
    (type) => LEFT_OUT_BY_APP.has(type) && type !== "SLEEP_DURATION",
  );
  if (!integration || types.length === 0) return 0;
  const copies = await prisma.measurement.findMany({
    where: {
      userId,
      source: "APPLE_HEALTH",
      type: { in: types },
      deletedAt: null,
      measuredAt: {
        gte: new Date(written.from.getTime() - MEASURED_AT_TOLERANCE_MS),
        lte: new Date(written.to.getTime() + MEASURED_AT_TOLERANCE_MS),
      },
      // Named by its app, so a reading from anywhere else never matches.
      OR: integration.bundleIds.map((id) => ({
        externalSourceVersion: { startsWith: `${id}|` },
      })),
    },
    select: { id: true, type: true, value: true, measuredAt: true },
  });
  if (copies.length === 0) return 0;
  const twins = await findSameReadings(
    prisma,
    userId,
    integration.source,
    copies,
    sameShownValue,
  );
  if (twins.size === 0) return 0;
  const { count } = await prisma.measurement.updateMany({
    where: {
      id: { in: [...twins].map((i) => copies[i]!.id) },
      deletedAt: null,
    },
    data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
  });
  return count;
}

/**
 * The same over a span and every provider: the end of a file import, which
 * brings back a copy a provider's reading had replaced along with everything
 * else the person's own export holds.
 */
export async function retireRelayedCopiesOfAll(
  userId: string,
  span: { from: Date; to: Date },
): Promise<void> {
  for (const { connection } of INTEGRATION_BUNDLES) {
    await retireRelayedCopies(userId, connection, {
      types: LEFT_OUT_BY_APP,
      ...span,
    });
  }
}
