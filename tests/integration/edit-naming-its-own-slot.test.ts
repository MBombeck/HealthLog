/**
 * An edit that names the slot its row stands on leaves the row there, whatever
 * the new time. An app puts a row back that way. Bound by the clock, 08:00 put
 * on 13:01 read as missed in history and compliance, beside an extra dose.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { PUT as eventPUT } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { GET as complianceGET } from "@/app/api/medications/[id]/compliance/route";
import { PUT as medicationPUT } from "@/app/api/medications/[id]/route";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** A local time on 1 July 2026. */
const at = (time: string) => new Date(`2026-07-01T${time}:00+02:00`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const twiceDaily = {
  windowStart: "08:00",
  windowEnd: "08:00",
  timesOfDay: ["08:00", "13:00"],
};
const weekly = {
  windowStart: "10:00",
  windowEnd: "10:00",
  timesOfDay: ["10:00"],
  rollingIntervalDays: 7,
};
const PLANS = { "one plan": [twiceDaily], "two plans": [twiceDaily, weekly] };

/** Every dose of the morning taken, and how each surface counts them. */
async function start(plans: (typeof PLANS)[keyof typeof PLANS]) {
  vi.setSystemTime(at("00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await makeMedication(
    user,
    { startsOn: at("02:00"), createdAt: at("00:00") },
    plans,
  );
  const db = getPrismaClient();
  const take = async (time: string, takenAt: Date, over: object = {}) => {
    vi.setSystemTime(takenAt);
    const { status } = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: {
        takenAt: takenAt.toISOString(),
        scheduledFor: at(time).toISOString(),
        skipped: false,
        ...over,
      },
    });
    expect(status).toBe(201);
  };
  const change = async (timesOfDay: string[]) => {
    const { status } = await callRoute(medicationPUT, {
      method: "PUT",
      route: "/api/medications/{id}",
      params: { id },
      auth,
      body: {
        schedules: [
          { windowStart: timesOfDay[0], windowEnd: timesOfDay[0], timesOfDay },
        ],
      },
    });
    expect(status).toBe(200);
  };
  const rowOf = (time: string) =>
    db.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: id, deletedAt: null, scheduledFor: at(time) },
    });
  const put = async (time: string, body: object) => {
    const { id: eventId } = await rowOf(time);
    const { status } = await callRoute(eventPUT, {
      method: "PUT",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id, eventId },
      auth,
      body,
    });
    expect(status).toBe(200);
  };
  const counts = async () => {
    const now = new Date();
    const medication = await db.medication.findFirstOrThrow({
      where: { id },
      include: DOSE_LEDGER_MEDICATION_INCLUDE,
    });
    const ledger = await loadDoseLedger({
      medication,
      userId: user.id,
      userTz: TZ,
      from: at("00:00"),
      to: now,
      now,
    });
    const today = await buildMedsTodayBlock(db, user.id, TZ, now);
    const { data } = await callRoute<{
      compliance30: { taken: number; missed: number };
    }>(complianceGET, {
      method: "GET",
      route: "/api/medications/{id}/compliance",
      params: { id },
      auth,
    });
    const { taken, missed } = data!.compliance30;
    return {
      history: ledger.rows.map((r) => [r.kind, +r.at, !!r.intake?.takenAt]),
      today: [today.scheduledToday, today.takenToday],
      compliance: { taken, missed },
    };
  };
  await take("08:00", at("08:02"));
  if (plans.length > 1) await take("10:00", at("10:03"));
  await take("13:00", at("13:02"));
  vi.setSystemTime(at("13:31"));
  return { take, change, put, counts, rowOf };
}

const both = (time: string, takenAt: string, over = {}) => ({
  takenAt: at(takenAt).toISOString(),
  scheduledFor: at(time).toISOString(),
  ...over,
});

/** Each edit ends with the row on its slot, taken at the second time. */
const EDITS: Array<[string, string, string, object[]]> = [
  ["the other dose's time", "08:00", "13:01", [both("08:00", "13:01")]],
  ["the time of the dose before", "13:00", "08:03", [both("13:00", "08:03")]],
  ["its very minute", "08:00", "08:00", [both("08:00", "08:00")]],
  [
    "a skip taken back",
    "08:00",
    "08:02",
    [{ skipped: true }, both("08:00", "08:02", { skipped: false })],
  ],
  ["an early time", "13:00", "08:00", [both("13:00", "08:00")]],
  [
    "a skip taken back onto a late time",
    "08:00",
    "13:01",
    [{ skipped: true }, both("08:00", "13:01", { skipped: false })],
  ],
  [
    "a corrected time taken back",
    "08:00",
    "08:02",
    [{ takenAt: at("09:10").toISOString() }, both("08:00", "08:02")],
  ],
  [
    "a late time taken back to another late one",
    "08:00",
    "12:58",
    [both("08:00", "13:01"), both("08:00", "12:58")],
  ],
  [
    "the slot alone, after its very minute",
    "08:00",
    "08:00",
    [both("08:00", "08:00"), { scheduledFor: at("08:00").toISOString() }],
  ],
];

it.each(
  Object.entries(PLANS).flatMap(([name, plans]) =>
    EDITS.map((edit) => [name, ...edit, plans] as const),
  ),
)("%s: %s", async (_plans, _how, slot, takenAt, bodies, plans) => {
  const j = await start(plans);
  const before = await j.counts();
  expect(
    before.history.every(([kind, , taken]) => kind === "slot" && taken),
  ).toBe(true);
  expect(before.compliance.missed).toBe(0);
  for (const body of bodies) await j.put(slot, body);
  expect((await j.rowOf(slot)).takenAt).toEqual(at(takenAt));
  expect(await j.counts()).toEqual(before);
});

it.each(["13:20", "08:30"])(
  "an extra dose of %s stays one when its skip is taken back",
  async (time) => {
    const j = await start(PLANS["one plan"]);
    await j.take(time, at(time), { scheduledFor: undefined, extraDose: true });
    const before = await j.counts();
    const own = both(time, time);
    await j.put(time, { skipped: true });
    await j.put(time, { ...own, skipped: false });
    expect(await j.counts()).toEqual(before);
  },
);

it("the time before a plan change names the moved dose", async () => {
  const j = await start(PLANS["one plan"]);
  await j.change(["09:00", "13:00"]);
  const before = await j.counts();
  await j.put("09:00", { skipped: true });
  await j.put("09:00", both("08:00", "08:02", { skipped: false }));
  expect((await j.rowOf("09:00")).takenAt).toEqual(at("08:02"));
  expect(await j.counts()).toEqual(before);
});

it("another slot named moves the row there", async () => {
  const j = await start(PLANS["one plan"]);
  await j.put("13:00", { skipped: true });
  await j.put("08:00", both("13:00", "13:01"));
  expect((await j.rowOf("13:00")).takenAt).toEqual(at("13:01"));
  const { history } = await j.counts();
  expect(history).toEqual([
    ["slot", +at("08:00"), false],
    ["slot", +at("13:00"), true],
  ]);
});
