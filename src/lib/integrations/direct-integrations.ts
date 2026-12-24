/**
 * The integrations HealthLog reads directly, and the apps of the same makers
 * that write the same readings into the phone's health store.
 *
 * A Withings scale writes each weighing to the Withings cloud and, through
 * the Withings app, to Health Connect or Apple Health. When the account has
 * the Withings integration connected, the weighing arrives twice: once as
 * `WITHINGS`, once from the phone. The cross-source merge only pairs manual
 * entries with Apple Health, so nothing would fold the two, and the reader's
 * source ranking would show one and keep the other. Leaving the app's records
 * out is the exact fix; the ±2 s same-reading check (`same-reading.ts`) stays
 * as a safety net for anything these lists do not name.
 *
 * One table per platform. Android leaves out a package whole, for as long as
 * the integration is connected (`packagesToSkip`). An iPhone is told the
 * types and the time span each integration has really delivered
 * (`healthkit-skip-periods.ts`), so Garmin, whose direct feed lacks some of
 * what its app writes, stands only in the iOS table.
 *
 * Google Health is the Fitbit Web API's successor and carries what the Fitbit
 * app records (Fitbit devices, Pixel Watch), so it maps to the Fitbit app.
 */
import type {
  MeasurementSource,
  MeasurementType,
  PrismaClient,
} from "@/generated/prisma/client";
import {
  APPLE_HEALTH_TYPE_MAP,
  CUMULATIVE_HK_TYPES,
} from "@/lib/measurements/apple-health-mapping";
import type { IntegrationKey } from "@/lib/integrations/status";

export type DirectIntegration =
  "withings" | "googleHealth" | "oura" | "polar" | "whoop";

export const INTEGRATION_PACKAGES: Readonly<
  Record<DirectIntegration, readonly string[]>
> = {
  withings: ["com.withings.wiscale2"],
  googleHealth: ["com.fitbit.FitbitMobile"],
  oura: ["com.ouraring.oura"],
  polar: ["fi.polar.polarflow"],
  whoop: ["com.whoop.android"],
};

/**
 * iOS apps by bundle id, each read from its App Store entry (Apple's search
 * API, 2026-12-24). An app whose id or coverage could not be confirmed is
 * left out: a wrong id costs a person their readings, a missing one only
 * sends some twice.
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
 * The metrics an iPhone can leave out by app. It sends day totals and heart
 * rate as `stats:` rows over every app at once, so a single app cannot be
 * taken out of those; the read-time ranking picks one source per day.
 */
export const LEFT_OUT_BY_APP: ReadonlySet<MeasurementType> = new Set(
  Object.values(APPLE_HEALTH_TYPE_MAP)
    .map((mapping) => mapping.measurementType)
    .filter((type) => type !== "PULSE" && !CUMULATIVE_HK_TYPES.has(type)),
);

/**
 * The metrics a relayed copy is matched to its direct reading in, one by one.
 * A night is ranked per source instead, not matched stage by stage.
 */
export const RELAYED_SPOT_TYPES: ReadonlySet<MeasurementType> = new Set(
  [...LEFT_OUT_BY_APP].filter((type) => type !== "SLEEP_DURATION"),
);

/** The integrations this account has connected right now. */
export async function connectedDirectIntegrations(
  prisma: PrismaClient,
  userId: string,
): Promise<DirectIntegration[]> {
  const [withings, googleHealth, whoop, user] = await Promise.all([
    prisma.withingsConnection.count({ where: { userId } }),
    prisma.googleHealthConnection.count({ where: { userId } }),
    prisma.whoopConnection.count({ where: { userId } }),
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        polarAccessTokenEncrypted: true,
        ouraAccessTokenEncrypted: true,
      },
    }),
  ]);
  const out: DirectIntegration[] = [];
  if (withings > 0) out.push("withings");
  if (googleHealth > 0) out.push("googleHealth");
  if (whoop > 0) out.push("whoop");
  if (user?.polarAccessTokenEncrypted) out.push("polar");
  if (user?.ouraAccessTokenEncrypted) out.push("oura");
  return out;
}

/** The package names to leave out for `integrations`. */
export function packagesToSkip(
  integrations: readonly DirectIntegration[],
): Set<string> {
  const out = new Set<string>();
  for (const integration of integrations) {
    for (const pkg of INTEGRATION_PACKAGES[integration]) out.add(pkg);
  }
  return out;
}
