/**
 * The integrations HealthLog reads directly, with the iPhone apps of the same
 * makers. A Withings scale writes each weighing to the Withings cloud and,
 * through the Withings app, to Apple Health, so with the integration connected
 * it arrives twice: once as `WITHINGS`, once from the phone. Naming the app
 * proves the common maker, so the two can be matched as one reading
 * (`batch-ingest/direct-twins.ts`, `relayed-copies.ts`).
 *
 * The phone always sends everything and the server decides, reading by
 * reading, what it already holds. It never tells the phone what to leave out:
 * such a promise outlives a restore or one metric's outage, and then neither
 * side has the reading. Health Connect leaves whole apps out instead
 * (`import/health-connect/skip-packages.ts`).
 */
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import {
  APPLE_HEALTH_TYPE_MAP,
  CUMULATIVE_HK_TYPES,
} from "@/lib/measurements/apple-health-mapping";
import type { IntegrationKey } from "@/lib/integrations/status";

/**
 * iOS apps by bundle id, each read from its App Store entry (Apple's search
 * API, 2026-12-24). An app whose id or coverage could not be confirmed is
 * left out: a missing one only keeps some readings twice.
 */
export const INTEGRATION_BUNDLES = [
  {
    connection: "withings",
    source: "WITHINGS",
    // https://apps.apple.com/us/app/withings/id542701020
    bundleIds: ["com.withings.wiScaleNG"],
  },
  {
    connection: "oura",
    source: "OURA",
    // https://apps.apple.com/us/app/oura/id1043837948
    bundleIds: ["com.ouraring.oura"],
  },
  {
    connection: "polar",
    source: "POLAR",
    // https://apps.apple.com/us/app/polar-flow/id717172678
    bundleIds: ["fi.polar.polarflow"],
  },
  {
    connection: "whoop",
    source: "WHOOP",
    // https://apps.apple.com/us/app/whoop/id933944389
    bundleIds: ["com.whoop.iphone"],
  },
  {
    connection: "google-health",
    source: "GOOGLE_HEALTH",
    // https://apps.apple.com/us/app/google-health-fitbit/id462638897
    bundleIds: ["com.fitbit.FitbitMobile"],
  },
  {
    connection: "garmin",
    source: "GARMIN",
    // https://apps.apple.com/us/app/garmin-connect/id583446403
    bundleIds: ["com.garmin.connect.mobile"],
  },
] as const satisfies ReadonlyArray<{
  connection: IntegrationKey;
  source: MeasurementSource;
  bundleIds: readonly string[];
}>;

/** An integration read directly, with its maker's iOS apps. */
export type BundledIntegration = (typeof INTEGRATION_BUNDLES)[number];

const BY_BUNDLE: ReadonlyMap<string, BundledIntegration> = new Map(
  INTEGRATION_BUNDLES.flatMap((i) => i.bundleIds.map((id) => [id, i] as const)),
);

/** The integration an iOS app's readings also arrive from, or null. */
export function directIntegrationOfBundle(
  bundleId: string | null | undefined,
): BundledIntegration | null {
  return (bundleId && BY_BUNDLE.get(bundleId)) || null;
}

/**
 * The metrics a relayed copy is matched to its direct reading in, one by one.
 * Day totals and heart rate come as `stats:` rows over every app at once and a
 * night is ranked per source, so none of those has a single twin.
 */
export const RELAYED_SPOT_TYPES: ReadonlySet<MeasurementType> = new Set(
  Object.values(APPLE_HEALTH_TYPE_MAP)
    .map((mapping) => mapping.measurementType)
    .filter(
      (type) =>
        type !== "PULSE" &&
        type !== "SLEEP_DURATION" &&
        !CUMULATIVE_HK_TYPES.has(type),
    ),
);
