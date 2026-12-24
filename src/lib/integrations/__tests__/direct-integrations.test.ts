import { describe, expect, it } from "vitest";

import { INTEGRATION_MEASUREMENT_SOURCE } from "@/lib/integrations/metric-freshness";

import {
  directSourceOfBundle,
  INTEGRATION_BUNDLES,
  INTEGRATION_PACKAGES,
  packagesToSkip,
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

  it("finds the source behind a bundle id by exact match only", () => {
    expect(directSourceOfBundle("com.withings.wiScaleNG")).toBe("WITHINGS");
    expect(directSourceOfBundle("com.withings.wiscaleng")).toBeNull();
    expect(directSourceOfBundle("constructor")).toBeNull();
    expect(directSourceOfBundle(undefined)).toBeNull();
  });
});
