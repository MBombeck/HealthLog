import { describe, expect, it } from "vitest";

import { INTEGRATION_MEASUREMENT_SOURCE } from "@/lib/integrations/metric-freshness";

import {
  directIntegrationOfBundle,
  INTEGRATION_BUNDLES,
  INTEGRATION_PACKAGES,
  packagesToSkip,
  RELAYED_SPOT_TYPES,
} from "../direct-integrations";

describe("the apps of directly connected integrations", () => {
  it("names each source as the rest of the server does", () => {
    for (const { connection, source } of INTEGRATION_BUNDLES) {
      expect(INTEGRATION_MEASUREMENT_SOURCE[connection]).toBe(source);
    }
  });

  it("holds an iOS entry for every Android one, and Garmin on iOS alone", () => {
    const ios = INTEGRATION_BUNDLES.map((i) => i.connection.replace("-h", "H"));
    expect([...ios].sort()).toEqual(
      [...Object.keys(INTEGRATION_PACKAGES), "garmin"].sort(),
    );
    expect(packagesToSkip(["withings"])).toEqual(
      new Set(["com.withings.wiscale2"]),
    );
  });

  it("matches spot readings one by one, no night, day total or heart rate", () => {
    expect(RELAYED_SPOT_TYPES.has("WEIGHT")).toBe(true);
    for (const type of ["SLEEP_DURATION", "PULSE", "ACTIVITY_STEPS"] as const) {
      expect(RELAYED_SPOT_TYPES.has(type)).toBe(false);
    }
  });

  it("finds the source behind a bundle id by exact match only", () => {
    expect(directIntegrationOfBundle("com.withings.wiScaleNG")?.source).toBe(
      "WITHINGS",
    );
    expect(directIntegrationOfBundle("com.withings.wiscaleng")).toBeNull();
    expect(directIntegrationOfBundle("constructor")).toBeNull();
    expect(directIntegrationOfBundle(undefined)).toBeNull();
  });
});
