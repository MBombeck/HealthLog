/**
 * Leaving the stored readiness (`COMPUTED_READINESS`) out of a read, for a
 * reader whose grant does not cover the whole record. A device's recovery
 * shares the kind and stays, so a read narrows by kind and source together,
 * before one source per day is picked: a day the device missed is then empty
 * and not the blend.
 */
import { Prisma, type MeasurementType } from "@/generated/prisma/client";
import type { HiddenMeasurements } from "@/lib/sharing/acting-domains";
import { COMPUTED_READINESS } from "@/lib/sharing/scope";

/** Whether `row` is HealthLog's own readiness and not a device's recovery. */
export function isComputedReadiness(row: {
  type: string;
  source: string;
}): boolean {
  return (
    row.type === COMPUTED_READINESS.type &&
    row.source === COMPUTED_READINESS.source
  );
}

/** Whether a stored row is one the caller's grant does not open. */
export function isHiddenMeasurement(
  row: { type: MeasurementType; source: string },
  hidden: HiddenMeasurements,
): boolean {
  return (
    hidden.types.includes(row.type) ||
    (hidden.readiness && isComputedReadiness(row))
  );
}

/**
 * The same as an `AND` over `measurements m`, or nothing. The two values are
 * code constants, bound as parameters.
 */
export function withoutReadinessSql(hide: boolean | undefined): Prisma.Sql {
  return hide
    ? Prisma.sql`AND NOT (m."type" = ${COMPUTED_READINESS.type}::measurement_type
        AND m."source" = ${COMPUTED_READINESS.source}::measurement_source)`
    : Prisma.empty;
}
