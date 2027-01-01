/**
 * The open dose of a weekly plan counted from the last one, taken on the day or
 * up to eight days later: by a tap, by the app's request sent again, by the
 * form, by two taps and a second phone. It is one dose on its planned time, and
 * the next one is seven days after the take.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { callRoute } from "../kit/call-route";
import { fromLast, start } from "../kit/dose-journey";
import { makeSession } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY = 24 * 60 * 60_000;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const DUE = new Date("2026-12-30T05:00:00Z");

/** Every 7 days at 06:00 in Berlin, the open dose on `DUE`. */
async function world(hasPrevious: boolean) {
  const previous = new Date(+DUE - 7 * DAY);
  const j = await start([fromLast(7, "06:00")], []);
  const id = j.medicationId;
  await prisma.medication.update({
    where: { id },
    data: {
      createdAt: hasPrevious ? previous : new Date(+DUE - DAY),
      startsOn: new Date(hasPrevious ? "2026-12-23" : "2026-12-30"),
    },
  });
  if (hasPrevious) {
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: j.user.id,
        medicationId: id,
        scheduledFor: previous,
        takenAt: previous,
        source: "WEB",
      },
    });
  }
  // The session of July has run out.
  vi.setSystemTime(DUE);
  const auth = await makeSession(j.user);
  const page = async (body: Record<string, unknown>) => {
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: { skipped: false, ...body },
    });
    expect(res.status).toBeLessThan(300);
  };
  const batch = async (key: string, takenAt: Date) => {
    const res = await callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth,
      body: {
        entries: [
          {
            medicationId: id,
            skipped: false,
            idempotencyKey: key,
            takenAt: takenAt.toISOString(),
            scheduledFor: DUE.toISOString(),
          },
        ],
      },
    });
    expect(res.status).toBeLessThan(300);
  };
  return { j: { ...j, asked: (now: Date) => j.asked(now, auth) }, page, batch };
}
type World = Awaited<ReturnType<typeof world>>;

const named = { scheduledFor: DUE.toISOString() };
const minutes = (from: Date, n: number) => new Date(+from + n * 60_000);

/** Each way records the dose at `t`; the clock stands there. */
const WAYS: Record<string, (w: World, t: Date) => Promise<void>> = {
  "a tap on the page": (w, t) => w.page({ ...named, takenAt: t.toISOString() }),
  "a tap that names no dose": (w) => w.page({}),
  "a tap in the app, sent again": async (w, t) => {
    await w.batch("tap-one", t);
    vi.setSystemTime(minutes(t, 30));
    await w.batch("tap-one", t);
  },
  "the form, in whole minutes": async (w, t) => {
    vi.setSystemTime(minutes(t, 4));
    await w.page({ ...named, takenAt: t.toISOString() });
  },
  "two taps and a second phone": async (w, t) => {
    await w.batch("tap-one", t);
    vi.setSystemTime(new Date(+t + 2000));
    await w.batch("tap-two", new Date(+t + 2000));
    vi.setSystemTime(minutes(t, 4));
    await w.batch("tap-three", minutes(t, 4));
    await w.page({ ...named, takenAt: minutes(t, 4).toISOString() });
  },
};

describe.each(Object.keys(WAYS))("%s", (way) => {
  it.each([
    ["with a dose seven days before", true],
    ["as the first dose", false],
  ])("is one dose on its planned time, %s", async (_name, hasPrevious) => {
    for (const late of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
      await truncateAllTables(prisma);
      const w = await world(hasPrevious);
      // 07:22 in Berlin.
      const takenAt = new Date(+DUE + late * DAY + 82 * 60_000);
      // The screen the tap is made on.
      await w.j.asked(takenAt);
      await WAYS[way]!(w, takenAt);
      const rows = await prisma.medicationIntakeEvent.findMany({
        where: {
          medicationId: w.j.medicationId,
          deletedAt: null,
          takenAt: { gte: DUE },
        },
      });
      // One that names no dose can stand on its own time; the plan counts on
      // from the take either way.
      expect(rows, `${late} days late`).toHaveLength(1);
      if (way !== "a tap that names no dose") {
        expect(rows[0]!.scheduledFor, `${late} days late`).toEqual(DUE);
      }
      const asked = await w.j.asked(minutes(takenAt, 60));
      // The kit counts the days from 1 July on; 30 December is the 183rd.
      const next = `${183 + late + 7} 06:00`;
      expect(asked, `${late} days late`).toMatchObject({
        list: next,
        card: next,
        dashboard: next,
        reminders: [],
      });
      expect(asked.today, `${late} days late`).toEqual([]);
    }
  });
});
