import { describe, expect, it } from "vitest";

import {
  READING_ORIGIN_MAX_LENGTH,
  buildHealthConnectOrigin,
  describeReadingOrigin,
  formatReadingOrigin,
} from "../reading-origin";

describe("buildHealthConnectOrigin", () => {
  it("joins the package and the device", () => {
    expect(
      buildHealthConnectOrigin({
        package: "com.sec.android.app.shealth",
        manufacturer: "samsung",
        model: "SM-R960",
      }),
    ).toBe("com.sec.android.app.shealth|samsung SM-R960");
  });

  it("keeps either side alone and answers null for neither", () => {
    expect(buildHealthConnectOrigin({ package: "com.strava" })).toBe(
      "com.strava|",
    );
    expect(buildHealthConnectOrigin({ model: "Pixel Watch 2" })).toBe(
      "|Pixel Watch 2",
    );
    expect(buildHealthConnectOrigin({})).toBeNull();
    expect(
      buildHealthConnectOrigin({ package: " ", manufacturer: "", model: null }),
    ).toBeNull();
  });

  it("does not say the maker twice", () => {
    expect(
      buildHealthConnectOrigin({
        package: "a.b",
        manufacturer: "Google",
        model: "Google Pixel Watch",
      }),
    ).toBe("a.b|Google Pixel Watch");
  });

  it("never carries a separator inside a part and stays inside the column", () => {
    const origin = buildHealthConnectOrigin({
      package: "a|b",
      manufacturer: "x".repeat(200),
      model: "y|z",
    })!;
    expect(origin.split("|")).toHaveLength(2);
    expect(origin.length).toBeLessThanOrEqual(READING_ORIGIN_MAX_LENGTH);
    expect(origin.startsWith("a b|")).toBe(true);
  });
});

describe("describeReadingOrigin", () => {
  it("names a known app and keeps an unknown package as it is", () => {
    expect(
      describeReadingOrigin(
        "HEALTH_CONNECT",
        "com.sec.android.app.shealth|samsung SM-R960",
      ),
    ).toEqual({ app: "Samsung Health", device: "samsung SM-R960" });
    expect(describeReadingOrigin("HEALTH_CONNECT", "org.example.app|")).toEqual(
      { app: "org.example.app", device: null },
    );
    expect(describeReadingOrigin("HEALTH_CONNECT", "|Pixel Watch 2")).toEqual({
      app: null,
      device: "Pixel Watch 2",
    });
  });

  it("does not read a package named like an object key as a known app", () => {
    expect(describeReadingOrigin("HEALTH_CONNECT", "constructor|")).toEqual({
      app: "constructor",
      device: null,
    });
  });

  it("reads an Apple product type as its device family", () => {
    expect(describeReadingOrigin("APPLE_HEALTH", "Watch7,1")).toEqual({
      app: null,
      device: "Apple Watch",
    });
    expect(describeReadingOrigin("APPLE_HEALTH", "iPhone15,2")).toEqual({
      app: null,
      device: "iPhone",
    });
    // An export's OS version is no device.
    expect(describeReadingOrigin("APPLE_HEALTH", "17.4")).toBeNull();
  });

  it("answers null without an origin and for every other source", () => {
    expect(describeReadingOrigin("HEALTH_CONNECT", null)).toBeNull();
    expect(describeReadingOrigin("HEALTH_CONNECT", "no separator")).toBeNull();
    expect(describeReadingOrigin("HEALTH_CONNECT", "|")).toBeNull();
    expect(describeReadingOrigin("WITHINGS", "a.b|c")).toBeNull();
  });
});

describe("formatReadingOrigin", () => {
  it("puts app and device on one line", () => {
    expect(
      formatReadingOrigin(
        "HEALTH_CONNECT",
        "com.sec.android.app.shealth|Galaxy Watch6",
      ),
    ).toBe("Samsung Health · Galaxy Watch6");
    expect(formatReadingOrigin("HEALTH_CONNECT", "com.strava|")).toBe("Strava");
    expect(formatReadingOrigin("MANUAL", null)).toBeNull();
  });
});
