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

  it("leaves a date without a time of day and a result without instants", async () => {
    resolveUserTimezone.mockClear();
    const result = {
      present: true,
      data: {
        takenAt: "2026-06-01T00:00:00.000Z",
        noon: "2026-06-01T12:00:00.000Z",
        date: "2026-06-01",
      },
    };
    expect(await withLocalInstants("u1", result)).toBe(result);
    expect(resolveUserTimezone).not.toHaveBeenCalled();
  });
});
