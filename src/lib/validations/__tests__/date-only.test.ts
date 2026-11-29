import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";

import { dateOnlyKey } from "@/lib/tz/date-only";
import { validateEntryInstant } from "@/lib/validations/entry-instant";
import {
  DATE_ONLY_FUTURE_MESSAGE,
  dateOnlyInput,
  dateOnlyOrInstant,
} from "@/lib/validations/date-only";
import { isoDateTime } from "@/lib/validations/datetime";

const AUCKLAND = "Pacific/Auckland";
const LOS_ANGELES = "America/Los_Angeles";

function at(iso: string): void {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(iso));
}

afterEach(() => {
  vi.useRealTimers();
});

function stored(schema: z.ZodType<Date>, value: unknown): string {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message);
  return parsed.data.toISOString();
}

describe("a date-only input", () => {
  it("accepts today in Auckland in the morning and stores that day", () => {
    // 09:00 on 30 November in Auckland is 20:00 on 29 November UTC.
    at("2026-11-29T20:00:00.000Z");
    const schema = dateOnlyInput(AUCKLAND);
    expect(stored(schema, "2026-11-30")).toBe("2026-11-30T12:00:00.000Z");
    // The instant the iOS app sends for that day, sixteen hours ahead of now.
    expect(stored(schema, "2026-11-30T12:00:00.000Z")).toBe(
      "2026-11-30T12:00:00.000Z",
    );
  });

  it("does not move a Los Angeles evening onto the next day", () => {
    // 20:00 on 29 November in Los Angeles is 04:00 on 30 November UTC.
    at("2026-11-30T04:00:00.000Z");
    const schema = dateOnlyInput(LOS_ANGELES);
    expect(dateOnlyKey(new Date(stored(schema, "2026-11-29")))).toBe(
      "2026-11-29",
    );
    // A picker instant from that evening names the 29th, not its UTC date.
    expect(stored(schema, "2026-11-30T03:59:00.000Z")).toBe(
      "2026-11-29T12:00:00.000Z",
    );
    // The UTC date is already the 30th, which is tomorrow there.
    const tomorrow = schema.safeParse("2026-11-30");
    expect(tomorrow.success).toBe(false);
    expect(tomorrow.error?.issues[0]?.message).toBe(DATE_ONLY_FUTURE_MESSAGE);
  });

  it("refuses a day that is in the future in the profile zone", () => {
    at("2026-11-29T20:00:00.000Z");
    const schema = dateOnlyInput(AUCKLAND);
    expect(schema.safeParse("2026-12-01").success).toBe(false);
    expect(schema.safeParse("2026-12-01T12:00:00.000Z").success).toBe(false);
  });

  it("lets a field that may lie ahead keep a future day", () => {
    at("2026-11-29T20:00:00.000Z");
    expect(
      stored(dateOnlyInput(AUCKLAND, { future: "allow" }), "2027-03-01"),
    ).toBe("2027-03-01T12:00:00.000Z");
  });

  it("refuses a day before 1900 and a string that names no day", () => {
    const schema = dateOnlyInput(AUCKLAND);
    expect(schema.safeParse("1899-12-31").success).toBe(false);
    expect(schema.safeParse("2012-02-30").success).toBe(false);
    expect(schema.safeParse("not a date").success).toBe(false);
    expect(schema.safeParse("2026-11-29T08:00Z").success).toBe(false);
  });
});

describe("a date of birth", () => {
  const WEST = "Pacific/Honolulu";
  const EAST = "Pacific/Tongatapu";
  const noon = "2012-05-14T12:00:00.000Z";

  it("round-trips YYYY-MM-DD to the same calendar day in any zone", () => {
    for (const zone of [WEST, EAST, AUCKLAND, LOS_ANGELES, "UTC"]) {
      const value = stored(dateOnlyInput(zone), "2012-05-14");
      expect(value).toBe(noon);
      expect(dateOnlyKey(new Date(value))).toBe("2012-05-14");
    }
  });

  it("stores a typed date and an iOS instant as the same calendar day", () => {
    // 14 May picked at 20:00 in Honolulu, and at 09:30 in Nuku'alofa.
    expect(stored(dateOnlyInput(WEST), "2012-05-15T06:00:00.000Z")).toBe(noon);
    expect(stored(dateOnlyInput(EAST), "2012-05-13T20:30:00+00:00")).toBe(noon);
  });

  it("keeps a stored value that comes back unchanged", () => {
    for (const echoed of [
      "2012-05-14T00:00:00.000Z",
      "2012-05-14T12:00:00.000Z",
    ]) {
      expect(stored(dateOnlyInput(WEST), echoed)).toBe(noon);
    }
  });
});

describe("a field that holds a day or an instant", () => {
  const instant = validateEntryInstant(
    isoDateTime({ offset: false }).transform((s) => new Date(s)),
  );

  it("reads a day and the noon anchor by the day rule", () => {
    at("2026-11-29T20:00:00.000Z");
    const schema = dateOnlyOrInstant(AUCKLAND, instant, { offset: false });
    expect(stored(schema, "2026-11-30")).toBe("2026-11-30T12:00:00.000Z");
    expect(stored(schema, "2026-11-30T12:00:00.000Z")).toBe(
      "2026-11-30T12:00:00.000Z",
    );
    expect(schema.safeParse("2026-12-01").success).toBe(false);
  });

  it("keeps every other instant on the instant bound", () => {
    at("2026-11-29T20:00:00.000Z");
    const schema = dateOnlyOrInstant(AUCKLAND, instant, { offset: false });
    expect(stored(schema, "2026-11-29T07:15:00.000Z")).toBe(
      "2026-11-29T07:15:00.000Z",
    );
    const ahead = schema.safeParse("2026-11-29T21:00:00.000Z");
    expect(ahead.success).toBe(false);
    expect(ahead.error?.issues[0]?.message).toBe(
      "Timestamp must not be in the future",
    );
  });
});
