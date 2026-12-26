import { describe, expect, it } from "vitest";

import {
  READING_ORIGIN_MAX_LENGTH,
  buildAppleHealthOrigin,
  buildHealthConnectOrigin,
  completedAppleHealthOrigin,
  completedHealthConnectOrigin,
  describeReadingOrigin,
  formatReadingOrigin,
  keptAppleHealthOrigin,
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

describe("completedHealthConnectOrigin", () => {
  const full = "com.sec.android.app.shealth|samsung SM-R960";
  const appOnly = "com.sec.android.app.shealth|";

  it("gives a row without an origin the whole origin", () => {
    expect(completedHealthConnectOrigin(null, full)).toBe(full);
    expect(completedHealthConnectOrigin(null, appOnly)).toBe(appOnly);
  });

  it("adds the device to a row that names only the app", () => {
    expect(completedHealthConnectOrigin(appOnly, full)).toBe(full);
    expect(completedHealthConnectOrigin("|samsung SM-R960", full)).toBe(full);
  });

  it("never replaces a part it already knows", () => {
    expect(completedHealthConnectOrigin(full, appOnly)).toBeNull();
    expect(completedHealthConnectOrigin(full, full)).toBeNull();
    expect(
      completedHealthConnectOrigin(appOnly, "com.strava|Pixel"),
    ).toBeNull();
    expect(
      completedHealthConnectOrigin(full, "com.sec.android.app.shealth|Pixel"),
    ).toBeNull();
  });

  it("leaves a row alone when the record brings no origin or the stored one has another shape", () => {
    expect(completedHealthConnectOrigin(null, null)).toBeNull();
    expect(completedHealthConnectOrigin(appOnly, undefined)).toBeNull();
    expect(completedHealthConnectOrigin("Watch7,1", full)).toBeNull();
  });
});

describe("buildAppleHealthOrigin", () => {
  it("names the app and a device of another maker, in the Health Connect shape", () => {
    expect(
      buildAppleHealthOrigin({
        bundleId: "com.withings.wiScaleNG",
        manufacturer: "Withings",
        model: "Body+",
        productType: "iPhone17,1",
      }),
    ).toBe("com.withings.wiScaleNG|Withings Body+");
  });

  it("takes the product type for an Apple device or without a device", () => {
    expect(
      buildAppleHealthOrigin({
        bundleId: "com.apple.health.5B0E2C2A-0000-4000-8000-000000000001",
        manufacturer: "Apple Inc.",
        model: "Watch",
        productType: "Watch7,1",
      }),
    ).toBe("com.apple.health|Watch7,1");
    expect(
      buildAppleHealthOrigin({
        bundleId: "com.lifescan.reveal",
        productType: "iPhone17,1",
      }),
    ).toBe("com.lifescan.reveal|iPhone17,1");
    // An Apple device without a product type keeps its own name.
    expect(
      buildAppleHealthOrigin({ manufacturer: "Apple", model: "Watch" }),
    ).toBe("|Apple Watch");
  });

  it("drops the device id behind Apple's own source, in either spelling", () => {
    expect(buildAppleHealthOrigin({ bundleId: "com.apple.Health" })).toBe(
      "com.apple.health|",
    );
    expect(
      buildAppleHealthOrigin({ bundleId: "com.apple.health.ABCDEF" }),
    ).toBe("com.apple.health|");
    expect(buildAppleHealthOrigin({ bundleId: "com.apple.healthy" })).toBe(
      "com.apple.healthy|",
    );
  });

  it("keeps the product type as it is without any origin field", () => {
    expect(buildAppleHealthOrigin({ productType: "Watch7,1" })).toBe(
      "Watch7,1",
    );
    expect(buildAppleHealthOrigin({})).toBeNull();
  });

  it("stays inside the column", () => {
    const origin = buildAppleHealthOrigin({
      bundleId: "a".repeat(120),
      manufacturer: "b".repeat(120),
      model: "c".repeat(120),
    })!;
    expect(origin.length).toBeLessThanOrEqual(READING_ORIGIN_MAX_LENGTH);
  });
});

describe("describeReadingOrigin, Apple Health with an app", () => {
  const line = (origin: string) => formatReadingOrigin("APPLE_HEALTH", origin);

  it("names the app and the device", () => {
    expect(line("com.withings.wiScaleNG|Withings Body+")).toBe(
      "Withings · Withings Body+",
    );
    expect(line("com.apple.health|Watch7,1")).toBe("Apple Watch");
    expect(line("com.strava.stravaride|Watch7,1")).toBe("Strava · Apple Watch");
    expect(line("org.example.app|")).toBe("org.example.app");
  });

  it("names a phone only while no app is known, since it then only carried the reading", () => {
    expect(line("com.lifescan.reveal|iPhone17,1")).toBe("OneTouch Reveal");
    expect(line("com.apple.health|iPhone17,1")).toBe("iPhone");
    expect(line("|iPad14,1")).toBe("iPad");
  });

  it("answers null when neither part says anything", () => {
    expect(line("com.apple.health|")).toBeNull();
    expect(line("|")).toBeNull();
  });
});

describe("completedAppleHealthOrigin", () => {
  const scale = "com.withings.wiScaleNG|Withings Body+";
  const watch = "com.apple.health|Watch7,1";

  it("gives a row the origin when it holds none, a phone or an app version", () => {
    for (const stored of [null, "iPhone15,2", "iPad14,1", "17.4"]) {
      expect(completedAppleHealthOrigin(stored, scale)).toBe(scale);
    }
  });

  it("completes a stored Apple Watch only with the same watch", () => {
    expect(completedAppleHealthOrigin("Watch7,1", watch)).toBe(watch);
    expect(completedAppleHealthOrigin("Watch6,1", watch)).toBeNull();
    expect(completedAppleHealthOrigin("Watch7,1", scale)).toBeNull();
  });

  it("never replaces a part it already knows", () => {
    expect(completedAppleHealthOrigin(scale, watch)).toBeNull();
    expect(completedAppleHealthOrigin("com.withings.wiScaleNG|", scale)).toBe(
      scale,
    );
    expect(completedAppleHealthOrigin(scale, "Watch7,1")).toBeNull();
  });

  it("changes nothing for an app that sends only the product type", () => {
    expect(completedAppleHealthOrigin(null, "Watch7,1")).toBeNull();
    expect(completedAppleHealthOrigin("iPhone15,2", "Watch7,1")).toBeNull();
  });
});

describe("keptAppleHealthOrigin", () => {
  const scale = "com.withings.wiScaleNG|Withings Body+";

  it("keeps an origin an export's app version would erase", () => {
    expect(keptAppleHealthOrigin(scale, "6.4.1")).toBe(scale);
    expect(keptAppleHealthOrigin(scale, null)).toBe(scale);
    expect(keptAppleHealthOrigin("Watch7,1", "11.0")).toBe("Watch7,1");
  });

  it("takes the incoming value where the stored one names nothing", () => {
    expect(keptAppleHealthOrigin("10.0", "11.0")).toBe("11.0");
    expect(keptAppleHealthOrigin(null, "11.0")).toBe("11.0");
    expect(keptAppleHealthOrigin("iPhone15,2", scale)).toBe(scale);
  });
});
