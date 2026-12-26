import { describe, expect, it } from "vitest";

import { INTEGRATION_PACKAGES } from "@/lib/import/health-connect/skip-packages";
import { INTEGRATION_MEASUREMENT_SOURCE } from "@/lib/integrations/metric-freshness";

import {
  directIntegrationOfBundle,
  INTEGRATION_BUNDLES,
  RELAYED_SPOT_TYPES,
} from "../direct-integrations";

describe("the apps of directly connected integrations", () => {
  it("names each source as the rest of the server does", () => {
    for (const { connection, source } of INTEGRATION_BUNDLES) {
      expect(INTEGRATION_MEASUREMENT_SOURCE[connection]).toBe(source);
    }
  });

  it("holds an iOS entry for every integration whose Android app is left out", () => {
    const ios = INTEGRATION_BUNDLES.map((i) => i.connection.replace("-h", "H"));
    const android = Object.entries(INTEGRATION_PACKAGES)
      .filter(([, packages]) => packages.length > 0)
      .map(([integration]) => integration);
    expect(ios).toEqual(expect.arrayContaining(android));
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
