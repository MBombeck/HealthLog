import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clocksDiffer,
  instantFieldValue,
  instantFromField,
  nowFieldValue,
  todayFieldValue,
  zoneLabel,
} from "@/lib/tz/instant-field";

const STORED = "2026-10-01T08:00:37.123Z";
const NY = "America/New_York";
const BERLIN = "Europe/Berlin";

/** The device's zone must not matter, so every case runs on three devices. */
describe.each(["UTC", "Asia/Tokyo", NY])("on a device in %s", (device) => {
  const previous = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = device;
  });
  afterEach(() => {
    process.env.TZ = previous;
  });

  it("shows the profile's wall clock and reads back the stored instant", () => {
    const text = instantFieldValue(STORED, NY);
    expect(text).toBe("2026-10-01T04:00");
    expect(instantFromField(text, NY, STORED)).toBe(STORED);
  });

  it("reads another text, and a new entry's, as the minute it says", () => {
    expect(instantFromField("2026-12-24T22:00", NY, STORED)).toBe(
      "2026-12-25T03:00:00.000Z",
    );
    expect(instantFromField("2026-12-24T22:00", NY)).toBe(
      "2026-12-25T03:00:00.000Z",
    );
    // A fixed offset, as the reported profile carried one.
    expect(instantFromField("2026-12-24T22:00", "Etc/GMT+4")).toBe(
      "2026-12-25T02:00:00.000Z",
    );
    expect(instantFromField("2026-06-01T12:00", "Asia/Kolkata")).toBe(
      "2026-06-01T06:30:00.000Z",
    );
  });

  it("reads an emptied or unreadable field as none", () => {
    expect(instantFromField("", NY, STORED)).toBeNull();
    expect(instantFromField("soon", NY, STORED)).toBeNull();
    expect(instantFromField("2026-02-31T10:00", NY)).toBeNull();
    expect(instantFieldValue("soon", NY)).toBe("");
  });

  it.each([
    [BERLIN, "2026-03-29T02:30", "2026-03-29T01:30:00.000Z", "03:30"],
    [NY, "2026-03-08T02:30", "2026-03-08T07:30:00.000Z", "03:30"],
    [
      "America/Santiago",
      "2026-09-06T00:00",
      "2026-09-06T04:00:00.000Z",
      "01:00",
    ],
  ])("moves a skipped hour in %s past the change", (zone, text, at, reads) => {
    expect(instantFromField(text, zone)).toBe(at);
    expect(instantFieldValue(at, zone).slice(11)).toBe(reads);
  });

  it.each([
    [BERLIN, "2026-10-25T02:30", "00:30", "01:30"],
    [NY, "2026-11-01T01:30", "05:30", "06:30"],
  ])(
    "tells the two passes of a repeated hour apart in %s",
    (zone, text, a, b) => {
      const day = text.slice(0, 10);
      const first = `${day}T${a}:00.000Z`;
      const second = `${day}T${b}:00.000Z`;
      expect(instantFieldValue(first, zone)).toBe(text);
      expect(instantFieldValue(second, zone)).toBe(text);
      // A stored instant stays where it is, untouched or with other minutes.
      for (const stored of [first, second]) {
        expect(instantFromField(text, zone, stored)).toBe(stored);
        const later = new Date(Date.parse(stored) + 10 * 60_000);
        expect(instantFromField(`${text.slice(0, 14)}40`, zone, stored)).toBe(
          later.toISOString(),
        );
      }
      // A new entry takes the first pass, long before and long after it.
      expect(instantFromField(text, zone, null, new Date(STORED))).toBe(first);
      expect(
        instantFromField(text, zone, null, new Date("2026-12-01T00:00:00Z")),
      ).toBe(first);
      // Logged in the second pass, "now" stays now.
      const during = new Date(Date.parse(second) + 60_000);
      expect(instantFromField(text, zone, null, during)).toBe(second);
    },
  );

  it("separates the passes of a half-hour change", () => {
    const zone = "Australia/Lord_Howe";
    const second = "2026-04-04T15:15:00.000Z";
    expect(instantFieldValue(second, zone)).toBe("2026-04-05T01:45");
    expect(instantFromField("2026-04-05T01:45", zone)).toBe(
      "2026-04-04T14:45:00.000Z",
    );
    expect(instantFromField("2026-04-05T01:50", zone, second)).toBe(
      "2026-04-04T15:20:00.000Z",
    );
  });

  it("round-trips every quarter of an hour around both changes", () => {
    for (const [zone, from] of [
      [BERLIN, "2026-03-28T20:00:00.000Z"],
      [BERLIN, "2026-10-24T20:00:00.000Z"],
      [NY, "2026-03-08T00:00:00.000Z"],
      [NY, "2026-11-01T00:00:00.000Z"],
    ] as const) {
      for (let i = 0; i < 48; i++) {
        const at = new Date(Date.parse(from) + i * 900_000).toISOString();
        const near = new Date(Date.parse(at) + 60_000).toISOString();
        expect(instantFromField(instantFieldValue(at, zone), zone, near)).toBe(
          at,
        );
      }
    }
  });

  it("names now and today on the profile's calendar", () => {
    const kiritimati = "Pacific/Kiritimati";
    const text = nowFieldValue(kiritimati);
    expect(todayFieldValue(kiritimati)).toBe(text.slice(0, 10));
    expect(todayFieldValue(kiritimati)).not.toBe(todayFieldValue("Etc/GMT+12"));
  });
});

describe("the note beside a field", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  const summer = new Date("2026-07-15T12:00:00Z");

  it("compares clocks, not names", () => {
    expect(clocksDiffer("Europe/Amsterdam", BERLIN, [winter, summer])).toBe(
      false,
    );
    expect(clocksDiffer("UTC", NY, [winter])).toBe(true);
    // Phoenix has no summer time: the same clock as Denver in winter only.
    expect(clocksDiffer("America/Phoenix", "America/Denver", [winter])).toBe(
      false,
    );
    expect(
      clocksDiffer("America/Phoenix", "America/Denver", [winter, summer]),
    ).toBe(true);
  });

  it("names a zone by its place, else by its offset", () => {
    expect(zoneLabel(NY, winter)).toBe("New York");
    expect(zoneLabel("America/Argentina/Buenos_Aires", winter)).toBe(
      "Buenos Aires",
    );
    expect(zoneLabel("Etc/GMT+4", winter)).toBe("UTC-04:00");
    expect(zoneLabel("Etc/GMT-3", winter)).toBe("UTC+03:00");
    expect(zoneLabel("UTC", winter)).toBe("UTC");
  });
});
