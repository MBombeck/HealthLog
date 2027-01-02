/**
 * A dose taken when needed is stored each time, and only the same tap, within a
 * minute, counts once. A second emergency dose a minute after the first was
 * answered "already taken", and so was every tablet of the day a weekly dose of
 * the same medication was taken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** A local time on 8 July 2026. */
const at = (time: string, day = 8) =>
  new Date(`2026-07-0${day}T${time}:00+02:00`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const plan = (time: string, over = {}) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  ...over,
});
const whenNeeded = plan("09:00", { scheduleType: "PRN" });
const PLANS = {
  "as needed": { own: { asNeeded: true }, plans: [] },
  "as needed, with a row": { own: { asNeeded: true }, plans: [whenNeeded] },
  "daily and as needed": { own: {}, plans: [plan("08:00"), whenNeeded] },
  "weekly and as needed": {
    own: {},
    plans: [plan("08:00", { rollingIntervalDays: 7 }), whenNeeded],
  },
};
const WAYS = ["page", "extra", "batch", "telegram"] as const;
type Way = (typeof WAYS)[number];

async function world(kind: keyof typeof PLANS) {
  vi.setSystemTime(at("00:00", 1));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { own, plans } = PLANS[kind];
  const { id } = await makeMedication(
    user,
    { startsOn: at("02:00", 1), createdAt: at("00:00", 1), ...own },
    plans,
  );
  const send = async (
    way: Way,
    time: string,
    key: string,
    body: {
      scheduledFor?: string;
      skipped?: boolean;
      idempotencyKey?: string;
    } = {},
  ) => {
    vi.setSystemTime(at(time));
    const takenAt = at(time).toISOString();
    if (way === "telegram") {
      await markMedicationTaken(user.id, id, key, "en", TZ);
      return;
    }
    const dose = { takenAt, skipped: false, idempotencyKey: key };
    const res =
      way === "batch"
        ? await callRoute(bulkPOST, {
            method: "POST",
            route: "/api/medications/intake/bulk",
            auth,
            body: {
              entries: [{ ...dose, medicationId: id, scheduledFor: takenAt }],
            },
          })
        : await callRoute(intakePOST, {
            method: "POST",
            route: "/api/medications/{id}/intake",
            params: { id },
            auth,
            // The page sends its key in the header.
            headers: { "idempotency-key": key },
            body: {
              takenAt,
              skipped: false,
              ...body,
              ...(way === "extra" && { extraDose: true }),
            },
          });
    expect(res.status).toBeLessThan(300);
  };
  const stored = async () => {
    const rows = await getPrismaClient().medicationIntakeEvent.findMany({
      where: {
        medicationId: id,
        deletedAt: null,
        takenAt: { gte: at("00:00") },
      },
      orderBy: { takenAt: "asc" },
    });
    return rows.map((row) =>
      row.takenAt!.toLocaleTimeString("en-GB", {
        timeZone: TZ,
        timeStyle: "short",
      }),
    );
  };
  const next = async () => {
    const [medication] = await buildMedicationsList(user.id, TZ);
    return medication!.nextDueAt;
  };
  return { send, stored, next, isPlanned: !("asNeeded" in own) };
}

describe.each(Object.keys(PLANS) as Array<keyof typeof PLANS>)("%s", (kind) => {
  it.each(WAYS)("stores a second dose a minute later, %s", async (way) => {
    const w = await world(kind);
    const planned = at("08:00").toISOString();
    const before = w.isPlanned ? ["08:02"] : [];
    if (w.isPlanned) {
      await w.send("page", "08:02", "planned", { scheduledFor: planned });
    }
    const next = await w.next();
    // Close to the planned dose, then minutes apart in the afternoon.
    const times = ["09:30", "14:00", "14:01", "14:04", "16:30"];
    for (const time of times) await w.send(way, time, `dose-${time}`);
    expect(await w.stored()).toEqual([...before, ...times]);
    // No such dose moves the plan.
    expect(await w.next()).toEqual(next);
  });

  it("stores one for two of one time, each under its own key", async () => {
    const w = await world(kind);
    for (const idempotencyKey of ["first-of-two", "second-of-two"]) {
      // Both name their own time, as the apps do.
      const own = { scheduledFor: at("14:00").toISOString(), idempotencyKey };
      await w.send("page", "14:00", idempotencyKey, own);
    }
    await w.send("batch", "15:00", "first-of-batch");
    await w.send("batch", "15:00", "second-of-batch");
    expect(await w.stored()).toEqual(["14:00", "15:00"]);
  });

  it("keeps no skip beside the recorded dose it names", async () => {
    const w = await world(kind);
    const own = { scheduledFor: at("14:00").toISOString() };
    await w.send("page", "14:00", "dose-to-skip", own);
    await w.send("page", "14:00", "the-skip-of-it", {
      ...own,
      skipped: true,
    });
    expect(await w.stored()).toEqual(["14:00"]);
    expect(
      await getPrismaClient().medicationIntakeEvent.count({
        where: { skipped: true },
      }),
    ).toBe(0);
  });

  // Inside the window of the daily dose, which stays open.
  it("skips the recorded dose a skip names, not the planned one", async () => {
    const w = await world(kind);
    await w.send("extra", "07:55", "dose-to-skip");
    const planned = w.isPlanned && (await w.next());
    await w.send("page", "08:40", "the-skip-of-it", {
      scheduledFor: at("07:55").toISOString(),
      skipped: true,
    });
    if (w.isPlanned) expect(await w.next()).toEqual(planned);
    expect(
      await getPrismaClient().medicationIntakeEvent.count({
        where: { skipped: true, scheduledFor: at("08:00") },
      }),
    ).toBe(0);
  });

  it.each(WAYS)("counts the same request once, %s", async (way) => {
    const w = await world(kind);
    await w.send(way, "14:00", "one-and-the-same");
    await w.send(way, "14:00", "one-and-the-same");
    expect(await w.stored()).toEqual(["14:00"]);
  });
});
