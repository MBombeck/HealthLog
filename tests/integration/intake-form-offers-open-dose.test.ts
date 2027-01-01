/**
 * What the intake form offers and sends for a dose that is still open, played
 * with the form's own functions against the real routes. The dose of a plan
 * counted from the last one stood in no answer the form reads, and one of
 * yesterday was outside its day: both were saved as extra doses and asked for
 * again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import {
  attributeIntake,
  markFixedSlots,
  openSlotsOf,
  slotFieldsOf,
  slotsForTake,
  takeWindow,
  type DayLedger,
} from "@/components/medications/intake-form/slot-attribution";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { localDayWindow } from "@/lib/tz/local-day";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** "8 09:00" is 09:00 in Berlin on 8 July 2026, a Wednesday. */
const at = (clock: string) => {
  const [day, time] = clock.split(" ");
  return new Date(`2026-07-${day!.padStart(2, "0")}T${time}:00+02:00`);
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const plan = (
  time: string,
  over: { rollingIntervalDays?: number; daysOfWeek?: string } = {},
) => ({ windowStart: time, windowEnd: time, timesOfDay: [time], ...over });
const weekly = plan("09:00", { rollingIntervalDays: 7 });
const wednesdays = plan("09:00", { daysOfWeek: "3" });

async function world(plans: ReturnType<typeof plan>[], taken: string[]) {
  vi.setSystemTime(at("1 00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await makeMedication(
    user,
    { startsOn: at("1 02:00"), createdAt: at("1 00:00") },
    plans,
  );
  const post = async (now: string, body: object) => {
    vi.setSystemTime(at(now));
    const { status } = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: { takenAt: at(now).toISOString(), skipped: false, ...body },
    });
    return status;
  };
  for (const clock of taken) {
    await post(clock, { scheduledFor: at(clock).toISOString() });
  }
  const history = async (query: Record<string, string>) =>
    (
      await callRoute(historyGET, {
        method: "GET",
        route: "/api/medications/{id}/dose-history",
        params: { id },
        auth,
        query,
      })
    ).data as DayLedger;
  const countsAnyTake =
    plans.length === 1 && plans[0]!.rollingIntervalDays !== undefined;
  return {
    post,
    history,
    /** The form opened at `now`: what it says, and what became of the save. */
    fill: async (now: string) => {
      vi.setSystemTime(at(now));
      const day = localDayWindow(
        `2026-07-${now.split(" ")[0]!.padStart(2, "0")}`,
        TZ,
      );
      const { from, to } = takeWindow(day);
      const ledger = await history({
        from: from.toISOString(),
        to: to.toISOString(),
        earlierSlots: "true",
      });
      const takenAt = at(now).toISOString();
      const says = attributeIntake({
        takenAt,
        slots: markFixedSlots(
          slotsForTake(openSlotsOf(ledger, day, takenAt), day, takenAt),
          plans,
        ),
        skipped: false,
        countNear: true,
      });
      return {
        dose: "slot" in says ? says.slot.instant : null,
        status: await post(now, slotFieldsOf(says, countsAnyTake)),
      };
    },
    next: async () => {
      const [medication] = await buildMedicationsList(user.id, TZ);
      return new Date(medication!.nextDueAt as string);
    },
  };
}

const mornings = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
const daily8 = plan("08:00");
const daily20 = plan("20:00");

describe("the intake form", () => {
  it.each([
    // Alone, minutes after it was due, before it, and from yesterday.
    ["weekly alone", [weekly], ["1 09:00"], "8 09:10", "8 09:00", "15 09:00"],
    ["weekly alone", [weekly], ["1 09:00"], "8 08:20", "8 09:00", "15 09:00"],
    ["weekly alone", [weekly], ["1 09:00"], "9 13:00", "8 09:00", "16 09:00"],
    ["Wednesdays", [wednesdays], ["1 09:00"], "9 13:00", "8 09:00", "15 09:00"],
    [
      "beside a dose at 20:00",
      [weekly, daily20],
      ["1 09:00", ...mornings.slice(0, 7).map((d) => `${d} 20:00`)],
      "8 09:10",
      "8 09:00",
      "8 20:00",
    ],
    [
      "beside a dose at 20:00",
      [weekly, daily20],
      ["1 09:00", ...mornings.slice(0, 8).map((d) => `${d} 20:00`)],
      "9 13:00",
      "8 09:00",
      "9 20:00",
    ],
    [
      "beside a dose at 08:00 taken before",
      [weekly, daily8],
      ["1 09:00", ...mornings.slice(0, 8).map((d) => `${d} 08:00`)],
      "8 09:10",
      "8 09:00",
      "9 08:00",
    ],
    [
      "the daily tablet, the weekly dose owed since yesterday",
      [weekly, daily8],
      ["1 09:00", ...mornings.slice(0, 8).map((d) => `${d} 08:00`)],
      "9 06:30",
      "9 08:00",
      "8 09:00",
    ],
    [
      "beside a second weekly one",
      [weekly, plan("20:00", { rollingIntervalDays: 7 })],
      ["1 09:00", "1 20:00"],
      "8 09:10",
      "8 09:00",
      "8 20:00",
    ],
  ])("%s, %#", async (_name, plans, taken, now, dose, next) => {
    const w = await world(plans, taken);
    expect(await w.fill(now)).toEqual({ dose: at(dose), status: 201 });
    expect(await w.next()).toEqual(at(next));
  });

  it("takes the overdue dose after a skip, one plan", async () => {
    const w = await world([weekly], ["1 09:00"]);
    await w.post("8 09:30", {
      skipped: true,
      takenAt: undefined,
      scheduledFor: at("8 09:00").toISOString(),
    });
    expect(await w.next()).toEqual(at("15 09:00"));
    expect(await w.fill("16 13:00")).toEqual({
      dose: at("15 09:00"),
      status: 201,
    });
    expect(await w.next()).toEqual(at("23 09:00"));
  });
});
