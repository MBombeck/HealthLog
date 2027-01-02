/**
 * One dose ticked on two devices. The second take names the dose, by its slot,
 * its pin, its row or the reminder it answers, and it is that dose whatever time
 * it gives: now, the planned time itself, or one from before. Asked of the plan
 * alone, a dose counted from the last one was stored twice, since the plan had
 * moved on with the first take. Only a take of its own time a dose apart from
 * the first, on such a plan, is another tablet (`repeats-held-take.ts`).
 *
 * `DEVICE_GRID=full` plays every plan, distance and way, `DEVICE_PLAN` one of
 * the plans; the run without them a part.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as rowPOST } from "@/app/api/medications/intake/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { userDayKey } from "@/lib/tz/format";
import { callRoute } from "../kit/call-route";
import {
  at,
  daily,
  fromLast,
  onDays,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const FULL = process.env.DEVICE_GRID === "full";
const SLOT = "7 14:00";
const MINUTE = 60_000;
const before = (minutes: number) => new Date(+at(SLOT) - minutes * MINUTE);
/** The dose of the case, the open one of three days ago where it was left. */
let due = at(SLOT);

/** The row the second device had loaded before the first tick. */
let loaded: { id: string } | null = null;

beforeEach(async () => {
  loaded = null;
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const post = (j: Journey, body: Record<string, unknown>) =>
  callRoute(intakePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: j.medicationId },
    auth: j.auth,
    body: { skipped: false, ...body },
  });

const bulk = async (j: Journey, entry: Record<string, unknown>) => {
  const res = await callRoute(bulkPOST, {
    method: "POST",
    route: "/api/medications/intake/bulk",
    auth: j.auth,
    body: {
      entries: [
        {
          medicationId: j.medicationId,
          skipped: false,
          idempotencyKey: `queue-${+new Date()}-${JSON.stringify(entry)}`.slice(
            0,
            120,
          ),
          scheduledFor: due,
          ...entry,
        },
      ],
    },
  });
  return (res.data as { entries: Array<{ status: string; reason?: string }> })
    .entries[0]!;
};

const rowOf = (j: Journey) =>
  prisma.medicationIntakeEvent.findFirst({
    where: {
      medicationId: j.medicationId,
      scheduledFor: due,
      deletedAt: null,
    },
  });

/** "once more" for the answer that the dose is recorded, "stored" otherwise. */
type Ways = Record<string, (j: Journey, takenAt: Date) => Promise<string>>;
const WAYS: Ways = {
  "the page by name": async (j, takenAt) => {
    const { data } = await post(j, { takenAt, scheduledFor: due });
    return (data as { alreadyTaken?: boolean }).alreadyTaken
      ? "once more"
      : "stored";
  },
  "the page by pin": async (j, takenAt) => {
    const res = await post(j, { takenAt, forceSlotInstant: due });
    if (res.status < 300) {
      return (res.data as { alreadyTaken?: boolean }).alreadyTaken
        ? "once more"
        : "stored";
    }
    return res.meta?.errorCode === "medications.intake.force_slot.occupied"
      ? "once more"
      : `refused: ${res.meta?.errorCode}`;
  },
  "the batch by name": async (j, takenAt) => {
    const { status } = await bulk(j, { takenAt });
    return status === "alreadyTaken" ? "once more" : status;
  },
  "the batch by pin": async (j, takenAt) => {
    const { status, reason } = await bulk(j, {
      takenAt,
      forceSlotInstant: due,
    });
    return status === "alreadyTaken" || reason === "force_slot_occupied"
      ? "once more"
      : `${status} ${reason}`;
  },
  // Today's row, loaded before the other device answered it.
  "its row": async (j) => {
    const row = loaded ?? (await rowOf(j));
    if (!row) return "once more";
    const res = await callRoute(rowPOST, {
      method: "POST",
      route: "/api/medications/intake",
      auth: j.auth,
      body: { intakeId: row.id, status: "taken" },
    });
    return res.status < 300 ? "once more" : `refused: ${res.status}`;
  },
  "the reminder in Telegram": async (j) => {
    const { id: scheduleId } = await prisma.medicationSchedule.findFirstOrThrow(
      { where: { medicationId: j.medicationId, timesOfDay: { has: "14:00" } } },
    );
    await prisma.telegramReminderMessage.deleteMany();
    await prisma.telegramReminderMessage.create({
      data: {
        recipientUserId: j.user.id,
        medicationId: j.medicationId,
        scheduleId,
        chatId: "1",
        messageId: 7,
        phase: "GREEN",
        date: userDayKey(due, "Europe/Berlin"),
        timeOfDay: "14:00",
      },
    });
    const { message } = await markMedicationTaken(
      j.user.id,
      j.medicationId,
      `telegram:${+new Date()}`,
      "en",
      "Europe/Berlin",
      { chatId: "1", messageId: 7, dose: null },
    );
    return /already/i.test(message) ? "once more" : "stored";
  },
};

/** The plans, the earlier doses, and the dose before the one of the case. */
const PLANS: Record<string, [Plan[], string[], string]> = {
  daily: [[daily("14:00")], run("14:00", 1, 5), "6 14:00"],
  "twice a day": [
    [daily("08:00", "14:00")],
    [...run("08:00", 1, 6), ...run("14:00", 1, 6)],
    "7 08:00",
  ],
  "on Tuesdays and Saturdays": [[onDays("TU,SA", "14:00")], [], "4 14:00"],
  "every day from the last": [
    [fromLast(1, "14:00")],
    run("14:00", 1, 5),
    "6 14:00",
  ],
  "every 3 days from the last": [
    [fromLast(3, "14:00")],
    ["1 14:00"],
    "4 14:00",
  ],
  "every 6 days from the last": [[fromLast(6, "14:00")], [], "1 14:00"],
  "every 3 days beside a daily one in the evening": [
    [fromLast(3, "14:00"), daily("21:00")],
    ["1 14:00", ...run("21:00", 1, 6)],
    "4 14:00",
  ],
  "every 3 days beside a daily one half an hour later": [
    [fromLast(3, "14:00"), daily("14:30")],
    ["1 14:00", ...run("14:30", 1, 6)],
    "4 14:00",
  ],
  "every 3 days beside an open daily one": [
    [fromLast(3, "14:00"), daily("12:00")],
    ["1 14:00", ...run("12:00", 1, 6)],
    "4 14:00",
  ],
  "daily beside an open one every 3 days": [
    [daily("14:00"), fromLast(3, "12:00")],
    [...run("14:00", 1, 5), "1 12:00", "4 12:00"],
    "6 14:00",
  ],
  "every 6 days at two times": [
    [fromLast(6, "14:00"), fromLast(6, "13:00")],
    ["1 13:00", "7 13:00"],
    "1 14:00",
  ],
  "every 3 days beside every 2 days": [
    [fromLast(3, "14:00"), fromLast(2, "09:00")],
    ["1 14:00", ...["1", "3", "5", "7"].map((day) => `${day} 09:00`)],
    "4 14:00",
  ],
};
/** What became of the dose before. */
const EARLIER = [
  "taken",
  "skipped",
  // Two hours before the early tick, days after it was due.
  "skipped late",
  "left open",
] as const;
const PART = [
  "daily",
  "every 3 days from the last",
  "every 3 days beside an open daily one",
  "daily beside an open one every 3 days",
];

const ticks = FULL ? [355, 120, 3, -45, -500] : [200, -500];
const apart = [75, 400];
const firsts = FULL
  ? [
      "the page by name",
      "the batch by pin",
      "its row",
      "the reminder in Telegram",
    ]
  : ["its row", "the batch by name"];

/** The takes on record since the journey began. */
const taken = (j: Journey, doses: string[]) =>
  prisma.medicationIntakeEvent.findMany({
    where: {
      medicationId: j.medicationId,
      deletedAt: null,
      takenAt: { not: null, notIn: doses.map(at) },
    },
    omit: { plannedAt: false },
    orderBy: { id: "asc" },
  });

const ONE = process.env.DEVICE_PLAN;
describe.each(ONE ? [ONE] : FULL ? Object.keys(PLANS) : PART)("%s", (name) => {
  const [plans, earlier, previous] = PLANS[name]!;
  const isCounted = plans.find((plan) => plan.times.includes("14:00"))!.every;
  const rhythm = Math.min(...plans.flatMap(({ every }) => every ?? []));
  const apartFrom = (rhythm - Math.min(1, rhythm / 2)) * 24 * 60 * MINUTE;
  const cases = EARLIER.flatMap((state) =>
    firsts.flatMap((first) =>
      ticks.flatMap((early) =>
        apart.map((minutes) => [state, first, early, minutes] as const),
      ),
    ),
  );

  it.each(cases)(
    "the one before %s, ticked by %s %s min early, the other device %s min later",
    async (state, first, early, minutes) => {
      const doses = [...earlier, ...(state === "taken" ? [previous] : [])];
      const j = await start(plans, doses);
      if (state === "skipped") await j.skip(previous, previous);
      if (state === "skipped late") {
        vi.setSystemTime(before(480));
        await post(j, { skipped: true, scheduledFor: at(previous) });
      }
      // A plan counted from the last dose waits for the one left open.
      due = at(state === "left open" && isCounted ? previous : SLOT);
      const tick = before(early);
      vi.setSystemTime(tick);
      await j.asked(tick);
      const row = await rowOf(j);
      if (first === "its row" && !row) {
        await WAYS["the page by pin"]!(j, tick);
      } else {
        await WAYS[first]!(j, tick);
      }
      loaded = row;
      const [dose, ...others] = await taken(j, doses);
      expect(others).toEqual([]);
      expect(dose).toMatchObject({
        scheduledFor: due,
        plannedAt: due,
        takenAt: tick,
      });

      const arrival = new Date(+tick + minutes * MINUTE);
      vi.setSystemTime(arrival);
      const times = {
        now: arrival,
        "the planned time": due,
        "3 min after the slot": new Date(+due + 3 * MINUTE),
        "2 hours after the slot": new Date(+due + 120 * MINUTE),
        "before the first": new Date(+tick - 65 * MINUTE),
      };
      const wrong: string[] = [];
      for (const [when, takenAt] of Object.entries(times)) {
        if (takenAt > arrival) continue;
        for (const [way, send] of Object.entries(WAYS)) {
          const answer = await send(j, takenAt);
          const rows = await taken(j, doses);
          // A tablet of the 4th, sent after the dose was ticked on the 7th.
          const isOwn =
            isCounted !== undefined &&
            way.endsWith("by name") &&
            +takenAt !== +due &&
            +tick - +takenAt >= apartFrom;
          const isRight = isOwn
            ? answer !== "once more" && rows.length === 2
            : answer === "once more" && rows.length === 1;
          if (isOwn) {
            expect(rows[1]?.takenAt).toEqual(takenAt);
          }
          if (!isRight) {
            wrong.push(`${way}, taken ${when}: ${answer}, ${rows.length} rows`);
          }
          if (rows.length > 1) {
            await prisma.medicationIntakeEvent.deleteMany({
              where: { id: { in: rows.slice(1).map((row) => row.id) } },
            });
          }
        }
      }
      expect(wrong).toEqual([]);
      const [held] = await taken(j, doses);
      expect(held).toMatchObject({
        id: dose!.id,
        scheduledFor: due,
        takenAt: tick,
      });

      // A second one on purpose stays possible.
      await post(j, { takenAt: new Date(+arrival + 2000), extraDose: true });
      expect(await taken(j, doses)).toHaveLength(2);
    },
  );
});
