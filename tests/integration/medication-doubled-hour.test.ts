/**
 * A dose at a time the autumn change repeats is one dose.
 *
 * Berlin's clocks go back from 03:00 to 02:00 on 2027-10-31, so 02:30 comes
 * twice. East of UTC the today list placed the dose on the second 02:30 and
 * the dose history, the next dose and the write paths on the first: the same
 * dose had two instants, an hour apart, and a dose taken at the first 02:30
 * could stay open in the list. Every surface now means the first.
 *
 * The 2026 rows at the end were written before that, on the second instant.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn().mockResolvedValue({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  }),
}));

import { GET as listIntakes } from "@/app/api/medications/intake/route";
import { GET as listMedications } from "@/app/api/medications/route";
import { GET as getDoseHistory } from "@/app/api/medications/[id]/dose-history/route";
import { POST as recordIntake } from "@/app/api/medications/[id]/intake/route";
import {
  markMedicationSkipped,
  markMedicationTaken,
} from "@/lib/telegram-dose-writes";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dedupeUserIntakeSlots } from "@/lib/medications/intake-slot-dedup";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { userDayKey } from "@/lib/tz/format";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

beforeAll(async () => {
  await truncateAllTables(prisma);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(dispatchNotification).mockClear();
  await truncateAllTables(prisma);
});

afterAll(async () => {
  await truncateAllTables(prisma);
});

function at(instant: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
}

const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);

async function setup(timezone: string, time: string, now: Date) {
  at(now);
  const user = await makeUser({ timezone });
  const auth = await makeSession(user);
  const med = await makeMedication(
    user,
    { createdAt: plus(now, -60 * 24 * HOUR_MS), notificationsEnabled: true },
    [{ windowStart: time, windowEnd: time, timesOfDay: [time] }],
  );
  return { user, auth, med };
}

async function today(auth: RouteAuth) {
  const res = await callRoute<Array<{ scheduledAt: string; status: string }>>(
    listIntakes,
    {
      method: "GET",
      route: "/api/medications/intake",
      query: { scope: "today" },
      auth,
    },
  );
  expect(res.status).toBe(200);
  return res.data.map((r) => [r.scheduledAt, r.status]);
}

async function nextDue(auth: RouteAuth) {
  const res = await callRoute<Array<{ nextDueAt: string | null }>>(
    listMedications,
    { method: "GET", route: "/api/medications", auth },
  );
  expect(res.status).toBe(200);
  return res.data[0].nextDueAt;
}

/** The history's rows from 12 h before `around` to 12 h after. */
async function history(auth: RouteAuth, id: string, around: Date) {
  const res = await callRoute<{
    rows: Array<{ at: string; kind: string; status: string }>;
  }>(getDoseHistory, {
    method: "GET",
    route: "/api/medications/{id}/dose-history",
    params: { id },
    query: {
      from: plus(around, -12 * HOUR_MS).toISOString(),
      to: plus(around, 12 * HOUR_MS).toISOString(),
    },
    auth,
  });
  expect(res.status).toBe(200);
  return res.data.rows.map((r) => [r.at, r.kind, r.status]);
}

async function record(
  auth: RouteAuth,
  id: string,
  body: Record<string, unknown>,
) {
  const res = await callRoute<{ scheduledFor: string }>(recordIntake, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id },
    body,
    auth,
  });
  expect([200, 201]).toContain(res.status);
  return res.data.scheduledFor;
}

const ZONES = [
  ["Europe/Berlin", "02:30", "2027-10-31T00:30:00.000Z"],
  ["Australia/Sydney", "02:30", "2027-04-03T15:30:00.000Z"],
  ["America/New_York", "01:30", "2027-11-07T05:30:00.000Z"],
  ["America/Havana", "00:00", "2027-11-07T04:00:00.000Z"],
] as const;

describe.each(ZONES)(
  "a daily dose at a repeated time, %s %s",
  (tz, time, slotIso) => {
    const slot = new Date(slotIso);
    const second = plus(slot, HOUR_MS);

    it("has one instant in the list, the history and as the next dose", async () => {
      const { auth, med } = await setup(tz, time, plus(slot, -MINUTE_MS));
      expect(await nextDue(auth)).toBe(slotIso);
      at(slot);
      expect(await today(auth)).toEqual([[slotIso, "pending"]]);
      at(plus(second, MINUTE_MS));
      expect(await today(auth)).toEqual([[slotIso, "pending"]]);
      expect((await history(auth, med.id, slot)).map((r) => r[0])).toEqual([
        slotIso,
      ]);
    });

    it.each([
      ["the first", 0],
      ["the second", HOUR_MS],
    ])("taken in %s pass leaves nothing open", async (_pass, offset) => {
      const { auth, med } = await setup(tz, time, slot);
      await today(auth);
      const takenAt = plus(slot, offset + MINUTE_MS);
      at(takenAt);
      expect(
        await record(auth, med.id, {
          skipped: false,
          takenAt: takenAt.toISOString(),
        }),
      ).toBe(slotIso);

      at(plus(second, 5 * MINUTE_MS));
      expect(await today(auth)).toEqual([[slotIso, "taken"]]);
      expect(await history(auth, med.id, slot)).toEqual([
        [slotIso, "slot", expect.stringMatching(/^taken/)],
      ]);
      // The next dose is the next day's, 24 hours after the second pass.
      expect(await nextDue(auth)).toBe(
        plus(second, 24 * HOUR_MS).toISOString(),
      );
      await handleReminderCheck([]);
      expect(dispatchNotification).not.toHaveBeenCalled();
    });

    it("skipped leaves nothing open", async () => {
      const { auth, med } = await setup(tz, time, slot);
      await today(auth);
      at(plus(slot, MINUTE_MS));
      expect(
        await record(auth, med.id, { skipped: true, scheduledFor: slotIso }),
      ).toBe(slotIso);
      at(plus(second, 5 * MINUTE_MS));
      expect(await today(auth)).toEqual([[slotIso, "skipped"]]);
      expect(await history(auth, med.id, slot)).toEqual([
        [slotIso, "slot", "skipped"],
      ]);
    });

    it("lands on the slot when a phone still names the second pass", async () => {
      const { auth, med } = await setup(tz, time, slot);
      await today(auth);
      at(plus(second, 5 * MINUTE_MS));
      expect(
        await record(auth, med.id, {
          skipped: true,
          scheduledFor: second.toISOString(),
        }),
      ).toBe(slotIso);
      expect(await today(auth)).toEqual([[slotIso, "skipped"]]);
    });

    it.each(["taken", "skipped"] as const)(
      "%s from the Telegram reminder answers the same slot",
      async (answer) => {
        const { user, auth, med } = await setup(tz, time, slot);
        await today(auth);
        const { id: scheduleId } =
          await prisma.medicationSchedule.findFirstOrThrow({
            where: { medicationId: med.id },
          });
        await prisma.telegramReminderMessage.create({
          data: {
            recipientUserId: user.id,
            medicationId: med.id,
            scheduleId,
            chatId: "1",
            messageId: 7,
            phase: "GREEN",
            date: userDayKey(slot, tz),
            timeOfDay: time,
          },
        });
        at(plus(second, 5 * MINUTE_MS));
        if (answer === "taken") {
          const reply = await markMedicationTaken(
            user.id,
            med.id,
            "telegram:take:1:7",
            "en",
            tz,
            { chatId: "1", messageId: 7, dose: null },
          );
          expect(reply.ok).toBe(true);
        } else {
          await markMedicationSkipped({
            userId: user.id,
            userTz: tz,
            medicationId: med.id,
            tap: { chatId: "1", messageId: 7, dose: null },
          });
        }
        expect(await today(auth)).toEqual([[slotIso, answer]]);
        const rows = await prisma.medicationIntakeEvent.findMany({
          where: { medicationId: med.id, deletedAt: null },
        });
        expect(rows.map((r) => r.scheduledFor.toISOString())).toEqual([
          slotIso,
        ]);
      },
    );

    it("is reminded of under the same instant, in both passes", async () => {
      await setup(tz, time, slot);
      for (const now of [
        plus(slot, 5 * MINUTE_MS),
        plus(second, 5 * MINUTE_MS),
      ]) {
        at(now);
        await handleReminderCheck([]);
      }
      const named = vi
        .mocked(dispatchNotification)
        .mock.calls.map(([n]) => n.metadata?.scheduledAt);
      expect(named.length).toBeGreaterThan(0);
      expect(new Set(named)).toEqual(new Set([slotIso]));
      const minted = await prisma.medicationIntakeEvent.findMany({
        select: { scheduledFor: true },
      });
      for (const row of minted) expect(row.scheduledFor).toEqual(slot);
    });
  },
);

describe("rows of 2026-10-25 stored on the second 02:30", () => {
  const FIRST = "2026-10-25T00:30:00.000Z";
  const SECOND = new Date("2026-10-25T01:30:00.000Z");

  it.each([
    {
      name: "taken in the first pass",
      row: { takenAt: new Date("2026-10-25T00:31:00.000Z") },
      status: /^taken/,
    },
    {
      name: "taken in the second pass",
      row: { takenAt: new Date("2026-10-25T01:31:00.000Z") },
      status: /^taken/,
    },
    { name: "skipped", row: { skipped: true }, status: /^skipped$/ },
    { name: "missed", row: { autoMissed: true }, status: /^missed$/ },
  ])("$name reads as one dose", async ({ row, status }) => {
    const { user, auth, med } = await setup(
      "Europe/Berlin",
      "02:30",
      new Date("2026-10-27T12:00:00.000Z"),
    );
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: SECOND,
        source: "REMINDER",
        ...row,
      },
    });
    const read = () => history(auth, med.id, SECOND);
    expect(await read()).toEqual([
      [FIRST, "slot", expect.stringMatching(status)],
    ]);
    await dedupeUserIntakeSlots(user.id);
    expect(await read()).toEqual([
      [FIRST, "slot", expect.stringMatching(status)],
    ]);
  });

  /** The skip somebody tapped on the second 02:30 the today list left open. */
  async function skippedOnSecondPass() {
    const { user, auth, med } = await setup(
      "Europe/Berlin",
      "02:30",
      new Date("2026-10-27T12:00:00.000Z"),
    );
    const skip = await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: SECOND,
        skipped: true,
        source: "WEB",
      },
    });
    return { user, auth, med, skip };
  }
  const TAKEN = [[FIRST, "slot", expect.stringMatching(/^taken/)]];

  it("a take goes before the skip on the second pass", async () => {
    const { user, auth, med, skip } = await skippedOnSecondPass();
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: new Date(FIRST),
        takenAt: new Date("2026-10-25T00:31:00.000Z"),
        source: "WEB",
      },
    });
    expect(await history(auth, med.id, SECOND)).toEqual(TAKEN);
    // The skip itself stays stored.
    expect(
      await prisma.medicationIntakeEvent.findUniqueOrThrow({
        where: { id: skip.id },
      }),
    ).toMatchObject({ skipped: true, deletedAt: null });
  });

  it.each([
    { name: "its time", body: {} },
    { name: "its slot", body: { scheduledFor: FIRST } },
    { name: "a slot to force", body: { forceSlotInstant: FIRST } },
  ])("a take entered later with $name goes before it", async ({ body }) => {
    const { auth, med } = await skippedOnSecondPass();
    await record(auth, med.id, {
      skipped: false,
      takenAt: "2026-10-25T00:31:00.000Z",
      ...body,
    });
    expect(await history(auth, med.id, SECOND)).toEqual(TAKEN);
  });

  it("a skip goes before the miss of the same dose", async () => {
    const { user, auth, med } = await skippedOnSecondPass();
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: new Date(FIRST),
        autoMissed: true,
        source: "REMINDER",
      },
    });
    expect(await history(auth, med.id, SECOND)).toEqual([
      [FIRST, "slot", "skipped"],
    ]);
  });

  it("drops the open row beside the take of the same dose", async () => {
    const { user, auth, med } = await setup(
      "Europe/Berlin",
      "02:30",
      new Date("2026-10-27T12:00:00.000Z"),
    );
    const base = { userId: user.id, medicationId: med.id };
    await prisma.medicationIntakeEvent.createMany({
      data: [
        { ...base, scheduledFor: SECOND, source: "REMINDER", autoMissed: true },
        {
          ...base,
          scheduledFor: new Date(FIRST),
          takenAt: new Date("2026-10-25T00:31:00.000Z"),
          source: "WEB",
        },
      ],
    });
    const expected = [[FIRST, "slot", expect.stringMatching(/^taken/)]];
    expect(await history(auth, med.id, SECOND)).toEqual(expected);
    await dedupeUserIntakeSlots(user.id);
    expect(await history(auth, med.id, SECOND)).toEqual(expected);
  });
});
