/**
 * The same take is the same dose whichever way it comes in: by the page, the
 * batch of the app, a tick on the row of the day's list, Telegram or a pill box
 * with a token. The tick was held to minutes ahead of its dose: the one of
 * 14:00 ticked at 11:00 was refused, and the one of 20:00 ticked at 17:00 was
 * an extra dose and asked for again. Telegram and the batch went by the window
 * alone, and 08:00 taken at 12:30 was reminded on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-every-way-same-dose-32-bytes-min-123456789";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as ingestPOST } from "@/app/api/ingest/medication/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  later,
  naming,
  onDays,
  run,
  start,
  type Journey,
} from "../kit/dose-journey";
import { makeToken } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

type Record = (j: Journey, when: string, dose: string) => Promise<unknown>;

const NAMED: { [way: string]: Record } = {
  page: (j, when, dose) => j.take("page", when, dose),
  batch: (j, when, dose) => j.take("batch", when, dose),
  row: async (j, when, dose) => {
    // The list of the day has a row for every dose.
    await j.asked(when);
    const { id } = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { scheduledFor: at(dose), deletedAt: null },
    });
    const res = await callRoute(statusPOST, {
      method: "POST",
      route: "/api/medications/intake",
      auth: j.auth,
      body: {
        intakeId: id,
        status: "taken",
        takenAt: at(when).toISOString(),
      },
    });
    expect(res.status).toBe(200);
    // The same row, and no second one.
    const live = { medicationId: j.medicationId, deletedAt: null };
    expect(
      await prisma.medicationIntakeEvent.findMany({
        where: { ...live, takenAt: { gte: at(when) } },
        select: { id: true },
      }),
    ).toEqual([{ id }]);
    expect(
      await prisma.medicationIntakeEvent.count({
        where: { ...live, scheduledFor: at(dose) },
      }),
    ).toBe(1);
    // The app shows the slot the answer names.
    const { scheduledFor } = res.data as { scheduledFor: string };
    expect([clockOf(scheduledFor)]).toEqual(await storedBy(j, when));
  },
  // The widget and the buttons of a reminder.
  pin: (j, when, dose) => j.pin(when, dose),
};

const UNNAMED: { [way: string]: Record } = {
  page: (j, when) => j.take("page", when),
  batch: (j, when) => j.take("batch", when),
  telegram: (j, when) => {
    vi.setSystemTime(at(when));
    return markMedicationTaken(
      j.user.id,
      j.medicationId,
      `tap-${when}`,
      "en",
      "Europe/Berlin",
    );
  },
  token: async (j, when) => {
    vi.setSystemTime(at(when));
    const res = await callRoute(ingestPOST, {
      method: "POST",
      route: "/api/ingest/medication",
      auth: await makeToken(j.user, {
        permissions: [
          "medication:ingest",
          `medication:${j.medicationId}:ingest`,
        ],
      }),
      body: { medicationName: "Tablet", idempotencyKey: `box-${when}` },
    });
    expect(res.status).toBeLessThan(300);
  },
};

const twice = (a: string, b: string) => ({
  plans: [daily(a, b)],
  taken: [...run(a, 1, 7), ...run(b, 1, 7)],
});

async function storedBy(j: Journey, when: string) {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      medicationId: j.medicationId,
      deletedAt: null,
      takenAt: { gte: at(when), lt: later(when, 1) },
    },
  });
  return rows.map((row) => clockOf(row.scheduledFor));
}

describe.each(Object.keys(NAMED))("named, %s", (way) => {
  it.each([
    {
      ...twice("08:00", "14:00"),
      first: "8 08:00",
      when: "8 11:00",
      dose: "8 14:00",
    },
    {
      ...twice("08:00", "20:00"),
      first: "8 08:00",
      when: "8 17:00",
      dose: "8 20:00",
    },
    {
      ...twice("08:00", "20:00"),
      first: null,
      when: "8 17:00",
      dose: "8 08:00",
    },
    {
      plans: [onDays("WE", "18:00")],
      taken: ["1 18:00"],
      first: null,
      when: "8 12:30",
      dose: "8 18:00",
    },
    {
      plans: [fromLast(3, "14:00"), onDays("WE", "13:00")],
      taken: ["1 13:00", "2 14:00", "5 14:00"],
      first: null,
      when: "8 13:00",
      dose: "8 14:00",
    },
  ])("$dose at $when", async ({ plans, taken, first, when, dose }) => {
    const j = await start(plans, taken);
    if (first) await j.take("page", first, first);
    await NAMED[way]!(j, when, dose);
    expect(await storedBy(j, when)).toEqual([dose]);
    for (const minutes of [1, 65, 190, 245]) {
      const asked = await j.asked(later(when, minutes));
      expect(naming(asked, dose), `+${minutes}`).toEqual([]);
    }
  });
});

describe("unnamed", () => {
  const CASES = [
    {
      plans: [daily("08:00")],
      taken: run("08:00", 1, 7),
      when: "8 12:30",
      dose: "8 08:00",
    },
    {
      plans: [daily("08:00")],
      taken: run("08:00", 1, 7),
      when: "8 18:30",
      dose: "8 08:00",
    },
    { ...twice("08:00", "14:00"), when: "8 12:30", dose: "8 08:00" },
    { ...twice("08:00", "14:00"), when: "8 13:40", dose: "8 14:00" },
    {
      plans: [onDays("WE", "18:00")],
      taken: ["1 18:00"],
      when: "8 13:00",
      dose: "8 18:00",
    },
  ];
  it.each(
    Object.keys(UNNAMED).flatMap((way) => CASES.map((c) => ({ ...c, way }))),
  )("$dose at $when, $way", async ({ plans, taken, when, dose, way }) => {
    const j = await start(plans, taken);
    await UNNAMED[way]!(j, when, dose);
    expect(await storedBy(j, when)).toEqual([dose]);
    for (const minutes of [1, 65, 190]) {
      const asked = await j.asked(later(when, minutes));
      expect(naming(asked, dose), `+${minutes}`).toEqual([]);
    }
  });
});
