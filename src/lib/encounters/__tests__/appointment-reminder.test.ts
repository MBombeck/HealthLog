/**
 * The never-nag property, proven rather than asserted in prose.
 *
 * A booked visit's reminder is a one-shot: both cadence columns are NULL, which
 * the schema documents as "anchored on `anchorDate`". The claim that follows —
 * that it can fire once and never again — is a claim about the SAME function
 * the cron calls to advance a fired reminder. If that function returned an
 * instant here, the row would re-arm every tick and nag forever about an
 * appointment that already happened, and nothing else in the system would
 * notice: the row is excluded from every list a person can see.
 *
 * The module said this test existed. It did not. That is the reason it does
 * now: a comment claiming a proof is worse than no comment, because it stops
 * the next reader looking.
 */
import { describe, expect, it } from "vitest";

import {
  appointmentNextDueAfterFiring,
  appointmentNotifyHour,
  appointmentReminderAddress,
  appointmentReminderDue,
  appointmentReminderVisitPath,
} from "@/lib/encounters/appointment-reminder";

const TZ = "Europe/Berlin";
const APPOINTMENT = new Date("2026-09-14T07:40:00.000Z");

/** The row shape a minted appointment reminder actually carries. */
const oneShot = {
  intervalDays: null,
  rrule: null,
  anchorDate: APPOINTMENT,
  notifyHour: 9,
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
};

describe("a fired appointment reminder can never re-arm", () => {
  it("has no next occurrence once its instant has passed", () => {
    const afterItFired = new Date("2026-09-14T08:00:00.000Z");

    expect(appointmentNextDueAfterFiring(oneShot, TZ, afterItFired)).toBeNull();
  });

  it("still has none a year later", () => {
    // The failure this rules out is a cadence quietly inferred from the anchor,
    // which would look correct on the day and nag every year after it.
    expect(
      appointmentNextDueAfterFiring(
        oneShot,
        TZ,
        new Date("2027-10-01T00:00:00.000Z"),
      ),
    ).toBeNull();
  });

  it("is not vacuous: a cadenced reminder DOES get a next occurrence", () => {
    // Without this, "returns null" would also pass for a function that returns
    // null unconditionally, which is the shape of green this repository keeps
    // being bitten by.
    const cadenced = { ...oneShot, intervalDays: 30 };

    expect(
      appointmentNextDueAfterFiring(
        cadenced,
        TZ,
        new Date("2026-09-14T08:00:00.000Z"),
      ),
    ).not.toBeNull();
  });
});

describe("when the nudge is due", () => {
  /** The tick's minutes (`registry/reminders.ts`): the first one at or after. */
  function firstTickFrom(due: Date): Date {
    const tick = new Date(due);
    if (tick.getUTCSeconds() || tick.getUTCMilliseconds()) {
      tick.setUTCMinutes(tick.getUTCMinutes() + 1, 0, 0);
    }
    while ((tick.getUTCMinutes() - 6 + 60) % 15 !== 0) {
      tick.setUTCMinutes(tick.getUTCMinutes() + 1);
    }
    return tick;
  }

  it.each([
    ["two weeks ahead", 14 * 24],
    ["five hours ahead", 5],
  ])("comes before the visit at every minute, booked %s", (_name, hours) => {
    for (let minute = 0; minute < 60; minute += 1) {
      const visit = new Date(APPOINTMENT);
      visit.setUTCMinutes(minute);
      const booked = new Date(visit.getTime() - hours * 3_600_000);
      const due = appointmentReminderDue(visit, TZ, booked)!;
      expect(due.getTime()).toBeGreaterThan(booked.getTime());
      expect(firstTickFrom(due).getTime()).toBeLessThan(visit.getTime());
    }
  });

  it("is the day before at the same hour, across a clock change too", () => {
    const booked = new Date("2026-10-01T00:00:00.000Z");
    // Monday 26 October, 09:40 in Berlin, a day after the clocks went back.
    expect(
      appointmentReminderDue(new Date("2026-10-26T08:40:00.000Z"), TZ, booked),
    ).toEqual(new Date("2026-10-25T08:40:00.000Z"));
    // Sunday itself, 09:40: Saturday 09:40 is still summer time.
    expect(
      appointmentReminderDue(new Date("2026-10-25T08:40:00.000Z"), TZ, booked),
    ).toEqual(new Date("2026-10-24T07:40:00.000Z"));
    // The first of a month.
    expect(
      appointmentReminderDue(new Date("2026-12-01T08:40:00.000Z"), TZ, booked),
    ).toEqual(new Date("2026-11-30T08:40:00.000Z"));
  });

  it("is two hours before at short notice, and none closer than that", () => {
    const before = (minutes: number) =>
      new Date(APPOINTMENT.getTime() - minutes * 60_000);
    expect(appointmentReminderDue(APPOINTMENT, TZ, before(23 * 60))).toEqual(
      before(120),
    );
    expect(appointmentReminderDue(APPOINTMENT, TZ, before(90))).toBeNull();
  });
});

describe("the hour the nudge fires", () => {
  it("is the appointment's own local hour, not the server's", () => {
    // 07:40 UTC is 09:40 in Berlin, so the nudge belongs at 9.
    expect(appointmentNotifyHour(APPOINTMENT, TZ)).toBe(9);
  });

  it("reads midnight as hour zero rather than twenty-four", () => {
    // Some locales format midnight as "24"; the column is 0–23.
    expect(
      appointmentNotifyHour(new Date("2026-09-14T22:00:00.000Z"), TZ),
    ).toBe(0);
  });

  it("follows the record's zone, so the same instant differs by zone", () => {
    expect(appointmentNotifyHour(APPOINTMENT, "UTC")).toBe(7);
  });
});

describe("the address an appointment reminder names", () => {
  const reminder = (practitionerUserId: string) => ({
    userId: "u1",
    origin: "ENCOUNTER",
    location: null,
    encounters: [
      {
        userId: "u1",
        practitioner: {
          userId: practitionerUserId,
          location: "Hauptstraße 1",
          locationEncrypted: null,
        },
      },
    ],
  });

  it("is the practice of the visit's practitioner, deleted from the address book or not", () => {
    // The select carries no `deletedAt`: the booked visit still shows the
    // practitioner, so the reminder names the same practice.
    expect(appointmentReminderAddress(reminder("u1"))).toBe("Hauptstraße 1");
  });

  it("counter-check: another account's practitioner names nothing", () => {
    expect(appointmentReminderAddress(reminder("u2"))).toBeNull();
    expect(
      appointmentReminderAddress({ ...reminder("u1"), encounters: [] }),
    ).toBeNull();
  });
});

describe("where an appointment's push opens", () => {
  const appointment = (visitUserId: string) => ({
    userId: "u1",
    origin: "ENCOUNTER",
    encounters: [{ id: "visit-1", userId: visitUserId }],
  });

  it("opens the visit, on the visits tab", () => {
    expect(appointmentReminderVisitPath(appointment("u1"))).toBe(
      "/checkups?visit=visit-1",
    );
  });

  it("counter-check: a checkup keeps the event's default, the checkups list", () => {
    expect(
      appointmentReminderVisitPath({
        ...appointment("u1"),
        origin: "VORSORGE",
      }),
    ).toBeNull();
    expect(
      appointmentReminderVisitPath({ ...appointment("u1"), encounters: [] }),
    ).toBeNull();
    // Another account's visit is never a tap target.
    expect(appointmentReminderVisitPath(appointment("u2"))).toBeNull();
  });
});
