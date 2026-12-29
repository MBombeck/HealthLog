/**
 * Which connected integrations keep their own app out of a Health Connect
 * sync. The map was kept by hand and missed the two integrations added after
 * it, so a new integration with a phone app has to say here what it does.
 */
import { describe, expect, it } from "vitest";

import { CONNECTION_KEYS } from "@/lib/integrations/connection-health";
import {
  INTEGRATION_PACKAGES,
  leavesOut,
  packagesToSkip,
  type DirectIntegration,
} from "@/lib/import/health-connect/skip-packages";
import { describeReadingOrigin } from "@/lib/measurements/reading-origin";

/** Connections without an app that writes to Health Connect, with why. */
const NO_PHONE_APP: Record<string, string> = {
  nightscout: "a server the person runs",
  sparkyfitness: "a server the person runs",
  dawarich: "a location history server",
  "health-connect-remote": "Health Connect's own export",
  "health-connect-app": "HealthLog Sync itself",
  "apple-health": "never on an Android phone",
};
/** Connection keys whose integration has another name in the map. */
const RENAMED: Record<string, DirectIntegration> = {
  "google-health": "googleHealth",
};

const ALL = Object.keys(INTEGRATION_PACKAGES) as DirectIntegration[];

describe("apps left out of a Health Connect sync", () => {
  it("knows every connected service with a phone app", () => {
    const missing = CONNECTION_KEYS.filter(
      (key) =>
        !(key in NO_PHONE_APP) &&
        !ALL.includes(RENAMED[key] ?? (key as DirectIntegration)),
    );
    expect(missing).toEqual([]);
    expect(CONNECTION_KEYS).toContain("garmin");
  });

  it("leaves out an app's workouts at least, and names it in the list", () => {
    const apps = [
      "com.withings.wiscale2",
      "com.fitbit.FitbitMobile",
      "com.ouraring.oura",
      "fi.polar.polarflow",
      "com.whoop.android",
      "com.garmin.android.apps.connectmobile",
      "com.strava",
    ];
    const every = leavesOut(ALL);
    expect(apps.filter((app) => every(app, true))).toEqual(apps);
    for (const integration of ALL) {
      const one = leavesOut([integration]);
      expect(
        apps.filter((app) => one(app, true)),
        integration,
      ).toHaveLength(1);
    }
    // The same package under the name the measurement list shows.
    for (const app of apps) {
      expect(describeReadingOrigin("HEALTH_CONNECT", `${app}|`)?.app).not.toBe(
        app,
      );
    }
  });

  it("keeps Garmin's and Strava's other readings", () => {
    const both = leavesOut(["garmin", "strava"]);
    expect(both("com.strava", false)).toBe(false);
    expect(both("com.garmin.android.apps.connectmobile", false)).toBe(false);
    // Whole apps only: the phone filters by this list itself.
    expect([...packagesToSkip(["garmin", "strava"])]).toEqual([]);
  });
});
