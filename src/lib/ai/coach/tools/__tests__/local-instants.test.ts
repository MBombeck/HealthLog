/** A tool result reaches the Coach with its times on the person's clock. */
import { describe, expect, it, vi } from "vitest";

const resolveUserTimezone = vi.fn(async () => "Europe/Berlin");
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: () => resolveUserTimezone(),
}));

import { findUnverifiedCoachNumbers } from "@/lib/ai/coach/coach-prose-grounding";
import { withLocalInstants } from "../local-instants";

const day = {
  date: "2026-07-14",
  sleepMinutes: 467,
  values: [{ type: "PULSE", value: 61, at: "2026-07-14T02:20:00.000Z" }],
};

describe("withLocalInstants", () => {
  it("writes an instant with the person's offset, in summer and in winter", async () => {
    const data = { at: "2026-12-25T08:30:00.000Z", days: [day] };
    const result = await withLocalInstants("u1", { present: true, data });
    expect(result.data).toEqual({
      at: "2026-12-25T09:30:00+01:00",
      days: [
        {
          ...day,
          values: [
            { type: "PULSE", value: 61, at: "2026-07-14T04:20:00+02:00" },
          ],
        },
      ],
    });
    // The rows may be the cached snapshot's own.
    expect(data.at).toBe("2026-12-25T08:30:00.000Z");
  });

  it("keeps the true local time in the reply", async () => {
    const reply = "Your sleep broke off, 4:20 was a pulse of 61.";
    const flagged = (data: unknown) =>
      findUnverifiedCoachNumbers(reply, [data]).map((f) => f.source);
    expect(flagged(day)).toEqual(["4:20"]);
    const { data } = await withLocalInstants("u1", {
      present: true,
      data: day,
    });
    expect(flagged(data)).toEqual([]);
    expect(
      findUnverifiedCoachNumbers("You slept 4 hours.", [data]),
    ).toHaveLength(1);
  });

  it("leaves a result without instants alone", async () => {
    resolveUserTimezone.mockClear();
    const result = { present: true, data: { date: "2026-06-01" } };
    expect(await withLocalInstants("u1", result)).toBe(result);
    expect(resolveUserTimezone).not.toHaveBeenCalled();
  });

  it("reads noon and midnight UTC as a bare date for a lab reading only", async () => {
    const noon = "2026-12-25T12:00:00.000Z";
    const midnight = "2026-12-25T00:00:00.000Z";
    const { data } = await withLocalInstants("u1", {
      present: true,
      data: {
        labs: [{ takenAt: noon, history: { firstTakenAt: midnight } }],
        events: [
          { kind: "labResult", at: noon },
          { kind: "checkup", at: noon },
          { kind: "intake", at: midnight },
        ],
        drawn: { takenAt: "2026-12-25T07:30:00.000Z" },
      },
    });
    expect(data).toEqual({
      labs: [{ takenAt: noon, history: { firstTakenAt: midnight } }],
      events: [
        { kind: "labResult", at: noon },
        { kind: "checkup", at: "2026-12-25T13:00:00+01:00" },
        { kind: "intake", at: "2026-12-25T01:00:00+01:00" },
      ],
      drawn: { takenAt: "2026-12-25T08:30:00+01:00" },
    });
  });

  it.each(["Europe/Berlin", "Pacific/Auckland"])(
    "names the day alone for an illness date without a time, in %s",
    async (tz) => {
      resolveUserTimezone.mockResolvedValueOnce(tz);
      const noon = "2026-12-25T12:00:00.000Z";
      const { data } = await withLocalInstants("u1", {
        present: true,
        data: {
          illness: { onsetAt: noon, resolvedAt: noon },
          events: [
            { kind: "illnessOnset", at: noon },
            { kind: "illnessResolved", at: noon },
          ],
        },
      });
      const day = "2026-12-25";
      expect(data).toEqual({
        illness: { onsetAt: day, resolvedAt: day },
        events: [
          { kind: "illnessOnset", at: day },
          { kind: "illnessResolved", at: day },
        ],
      });
    },
  );

  it("keeps the hour of an illness that began at any other instant", async () => {
    const { data } = await withLocalInstants("u1", {
      present: true,
      data: { onsetAt: "2026-12-25T11:00:00.000Z" },
    });
    expect(data).toEqual({ onsetAt: "2026-12-25T12:00:00+01:00" });
  });

  it("writes a Date like the string it would become", async () => {
    const { data } = await withLocalInstants("u1", {
      present: true,
      data: { at: new Date("2026-12-25T08:30:00Z") },
    });
    expect(data).toEqual({ at: "2026-12-25T09:30:00+01:00" });
  });

  it("grounds the time itself, never a length of sleep near it", async () => {
    const morning = [
      { metric: "sleep", latest: 467 },
      ...["05:15", "06:20", "07:00", "08:10"].map((time) => ({
        type: "PULSE",
        at: `2026-12-25T${time}:00+01:00`,
      })),
    ];
    const flagged = (reply: string) =>
      findUnverifiedCoachNumbers(reply, morning).map((f) => f.source);
    for (const length of [
      "5:12",
      "5 h 12 min",
      "5 h 15 min",
      "6:15",
      "7:07",
      "8:00",
    ]) {
      expect(flagged(`You slept ${length}.`)).toEqual([length]);
    }
    expect(flagged("You slept 5:15 hours.")).toEqual(["5:15"]);
    expect(flagged("Your sleep broke off, 5:15 was the first pulse.")).toEqual(
      [],
    );
  });
});
