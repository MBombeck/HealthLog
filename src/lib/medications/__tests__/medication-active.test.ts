/**
 * #1952 — the one rule for "is this medication active", and the pause span
 * read against a course that is over.
 */
import { describe, expect, it } from "vitest";

import {
  isMedicationActive,
  isMedicationActiveAt,
  medicationActiveWhere,
  pauseEraInCourse,
  pauseEraSpan,
} from "@/lib/medications/medication-active";

const TZ = "Europe/Berlin";
// 8 December, 23:30 in Berlin: still the 8th there, already late in UTC.
const NOW = new Date("2026-12-08T22:30:00.000Z");
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

describe("isMedicationActiveAt", () => {
  it("a daily course entirely in the past is not active", () => {
    expect(
      isMedicationActiveAt(
        {
          active: true,
          startsOn: day("2026-11-02"),
          endsOn: day("2026-11-08"),
        },
        NOW,
        TZ,
      ),
    ).toBe(false);
  });

  it("a single dose in the past is not active, switch on or off", () => {
    const single = { startsOn: day("2026-11-05"), endsOn: day("2026-11-05") };
    expect(isMedicationActiveAt({ ...single, active: true }, NOW, TZ)).toBe(
      false,
    );
    expect(isMedicationActiveAt({ ...single, active: false }, NOW, TZ)).toBe(
      false,
    );
  });

  it("a course ending today is active all day on the person's clock", () => {
    expect(
      isMedicationActiveAt(
        {
          active: true,
          startsOn: day("2026-12-01"),
          endsOn: day("2026-12-08"),
        },
        NOW,
        TZ,
      ),
    ).toBe(true);
  });

  it("a running course is active, an upcoming one too, a paused one not", () => {
    const running = { startsOn: day("2026-12-01"), endsOn: day("2026-12-20") };
    expect(isMedicationActiveAt({ ...running, active: true }, NOW, TZ)).toBe(
      true,
    );
    expect(isMedicationActiveAt({ ...running, active: false }, NOW, TZ)).toBe(
      false,
    );
    expect(
      isMedicationActiveAt(
        { active: true, startsOn: day("2027-01-01"), endsOn: null },
        NOW,
        TZ,
      ),
    ).toBe(true);
    expect(
      isMedicationActiveAt(
        { active: true, startsOn: null, endsOn: null },
        NOW,
        TZ,
      ),
    ).toBe(true);
  });

  it("a course ended with End course is not active from that instant", () => {
    expect(
      isMedicationActiveAt(
        {
          active: true,
          startsOn: day("2026-12-01"),
          endsOn: day("2026-12-08"),
          endedAt: new Date("2026-12-08T09:00:00.000Z"),
        },
        NOW,
        TZ,
      ),
    ).toBe(false);
  });
});

describe("isMedicationActive (the client form over the read wire)", () => {
  it("is the switch and the served course position together", () => {
    expect(isMedicationActive({ active: true, courseStatus: "ENDED" })).toBe(
      false,
    );
    expect(isMedicationActive({ active: true, courseStatus: "CURRENT" })).toBe(
      true,
    );
    expect(isMedicationActive({ active: true, courseStatus: "UPCOMING" })).toBe(
      true,
    );
    expect(isMedicationActive({ active: false, courseStatus: "CURRENT" })).toBe(
      false,
    );
  });
});

describe("pauseEraSpan", () => {
  const at = (iso: string) => new Date(iso);
  const pastCourse = { endsOn: day("2026-11-08"), endedAt: null };
  const era = (
    pausedAt: string,
    resumedAt: string | null,
    medication: { endsOn: Date | null; endedAt?: Date | null },
  ) => ({
    pausedAt: at(pausedAt),
    resumedAt: resumedAt ? at(resumedAt) : null,
    medication,
  });

  it("stops a pause left open, or resumed later, on the course's last day", () => {
    expect(
      pauseEraSpan(era("2026-11-05T10:00:00Z", null, pastCourse), TZ, NOW),
    ).toEqual({ start: "2026-11-05", end: "2026-11-08" });
    expect(
      pauseEraSpan(
        era("2026-11-05T10:00:00Z", "2026-12-01T10:00:00Z", pastCourse),
        TZ,
        NOW,
      ),
    ).toEqual({ start: "2026-11-05", end: "2026-11-08" });
    expect(
      pauseEraSpan(
        era("2026-11-05T10:00:00Z", "2026-11-06T10:00:00Z", pastCourse),
        TZ,
        NOW,
      ),
    ).toEqual({ start: "2026-11-05", end: "2026-11-06" });
  });

  it("drops a pause set after the course ended", () => {
    expect(
      pauseEraSpan(era("2026-12-08T10:00:00Z", null, pastCourse), TZ, NOW),
    ).toBeNull();
  });

  it("leaves a pause open on a course that ends today or has no end", () => {
    expect(
      pauseEraSpan(
        era("2026-12-05T10:00:00Z", null, { endsOn: day("2026-12-08") }),
        TZ,
        NOW,
      ),
    ).toEqual({ start: "2026-12-05", end: null });
    expect(
      pauseEraSpan(
        era("2026-12-05T10:00:00Z", null, { endsOn: null }),
        TZ,
        NOW,
      ),
    ).toEqual({ start: "2026-12-05", end: null });
  });
});

describe("medicationActiveWhere", () => {
  it("asks the switch, the End-course instant and the person's own today", () => {
    // 23:30 in Berlin is still the 8th there: a course ending on the 8th is
    // kept to the end of that day, not cut at UTC midnight.
    expect(medicationActiveWhere(NOW, "2026-12-08")).toEqual({
      AND: [
        { active: true },
        { OR: [{ endedAt: null }, { endedAt: { gt: NOW } }] },
        { OR: [{ endsOn: null }, { endsOn: { gte: day("2026-12-08") } }] },
      ],
    });
  });
});

describe("pauseEraInCourse", () => {
  const course = { endsOn: day("2026-11-08"), endedAt: null };

  it("drops a pause set after the course ended", () => {
    expect(
      pauseEraInCourse(
        { pausedAt: new Date("2026-12-04T10:00:00Z"), resumedAt: null },
        course,
        TZ,
        NOW,
      ),
    ).toBeNull();
  });

  it("resumes a pause that outlasts the course at the start of the next day", () => {
    const kept = pauseEraInCourse(
      { pausedAt: new Date("2026-11-05T10:00:00Z"), resumedAt: null },
      course,
      TZ,
      NOW,
    );
    // Midnight of 9 November in Berlin.
    expect(kept?.resumedAt).toEqual(new Date("2026-11-08T23:00:00.000Z"));
  });

  it("keeps a pause inside the course as stored", () => {
    const era = {
      pausedAt: new Date("2026-11-04T10:00:00Z"),
      resumedAt: new Date("2026-11-06T10:00:00Z"),
    };
    expect(pauseEraInCourse(era, course, TZ, NOW)).toBe(era);
  });
});
