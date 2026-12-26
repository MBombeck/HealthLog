/**
 * The dose the intake form names is the dose the row is stored on (#2279).
 *
 * The form reads the day's ledger, picks a slot and posts it; the server binds
 * the take by windows of its own. With own dose windows the late tail of one
 * dose reaches up to the next, and the form said 11:15 while the row was
 * stored on 09:30. End to end: the real read, the form's own functions, the
 * real write, the stored row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import {
  attributeIntake,
  openSlotsOf,
  slotFieldsOf,
  slotsForTake,
  takeWindow,
  type DayLedger,
} from "@/components/medications/intake-form/slot-attribution";
import { shiftDateKey } from "@/lib/tz/format";
import { instantFromField } from "@/lib/tz/instant-field";
import { localDayWindow } from "@/lib/tz/local-day";

import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { minutesToHm, modelSlot, seededRandom } from "../kit/intake-slot-model";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

const prisma = getPrismaClient();
const DAY_MS = 86_400_000;
const at = (day: string, hm: string, zone: string) =>
  instantFromField(`${day}T${hm}`, zone)!;

type Window = { timeOfDay: string; start: string; end: string };

beforeEach(() => truncateAllTables(prisma));

async function setup(
  zone: string,
  createdAt: Date,
  timesOfDay: string[],
  doseWindows?: Window[],
) {
  const user = await makeUser({ timezone: zone });
  const auth = await makeSession(user);
  const medication = await makeMedication(
    user,
    { createdAt, startsOn: new Date(createdAt.getTime() - 5 * DAY_MS) },
    [
      {
        windowStart: timesOfDay[0],
        windowEnd: timesOfDay[0],
        timesOfDay,
        scheduleType: "SCHEDULED",
        ...(doseWindows && { doseWindows }),
      },
    ],
  );
  return { auth, medication, zone };
}
type Setup = Awaited<ReturnType<typeof setup>>;

async function readDay({ auth, medication, zone }: Setup, day: string) {
  const window = localDayWindow(day, zone);
  const { from, to } = takeWindow(window);
  const res = await callRoute<DayLedger>(historyGET, {
    method: "GET",
    route: "/api/medications/{id}/dose-history",
    params: { id: medication.id },
    query: {
      from: from.toISOString(),
      to: to.toISOString(),
      earlierSlots: "true",
    },
    auth,
  });
  expect(res.status).toBe(200);
  return { ledger: res.data, window };
}

async function post(
  { auth, medication }: Setup,
  body: Record<string, unknown>,
) {
  const res = await callRoute<{ id: string }>(intakePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: medication.id },
    body,
    auth,
  });
  expect(res.status).toBe(201);
  return res.data.id;
}

/** What the form says and what is stored, for a dose at `day` `hm`. */
async function log(s: Setup, day: string, hm: string, skipped: boolean) {
  const takenAt = at(day, hm, s.zone);
  const { ledger, window } = await readDay(s, day);
  const said = attributeIntake({
    takenAt,
    slots: slotsForTake(openSlotsOf(ledger, window, takenAt), window, takenAt),
    skipped,
    countNear: true,
  });
  if (said.kind === "none") return { said, stored: null, ledger, window };
  const id = await post(s, { skipped, takenAt, ...slotFieldsOf(said) });
  const row = await prisma.medicationIntakeEvent.findUniqueOrThrow({
    where: { id },
  });
  return { said, stored: row.scheduledFor.toISOString(), ledger, window };
}

describe("own dose windows (#2279)", () => {
  const zone = "Europe/Berlin";
  const day = "2026-11-10";
  const own = (timeOfDay: string, start: string, end: string): Window => ({
    timeOfDay,
    start,
    end,
  });

  it.each([
    {
      name: "a coming dose within the hour, over the late tail of the last",
      times: ["09:30", "11:15"],
      windows: [own("09:30", "09:30", "10:00"), own("11:15", "11:15", "11:45")],
      hm: "10:30",
      answers: [0, "11:15"],
    },
    {
      name: "a wide evening window still open at 01:30",
      times: ["07:00", "21:00"],
      windows: [own("21:00", "21:00", "23:59")],
      hm: "01:30",
      answers: [-1, "21:00"],
    },
    {
      name: "a narrow evening window over at 00:45, 06:00 in reach",
      times: ["06:00", "21:00"],
      windows: [own("21:00", "21:00", "21:10")],
      hm: "00:45",
      answers: [0, "06:00"],
    },
    {
      name: "a narrow evening window over at 00:45, nothing else in reach",
      times: ["21:00"],
      windows: [own("21:00", "21:00", "21:10")],
      hm: "00:45",
      answers: [-1, "21:00"],
    },
  ] as const)(
    "$name: $hm is said and stored on one dose",
    async ({ times, windows, hm, answers: [offset, slotHm] }) => {
      for (const skipped of [false, true]) {
        await truncateAllTables(prisma);
        const s = await setup(
          zone,
          new Date("2026-10-20T00:00:00Z"),
          [...times],
          [...windows],
        );
        const { said, stored } = await log(s, day, hm, skipped);
        const slot = at(shiftDateKey(day, offset), slotHm, zone);
        expect("slot" in said && said.slot.instant.toISOString()).toBe(slot);
        expect(stored).toBe(slot);
      }
    },
  );

  it("sends when a dose is missed only to a reader that asks for the day's slots", async () => {
    const s = await setup(
      zone,
      new Date("2026-10-20T00:00:00Z"),
      ["21:00"],
      [own("21:00", "21:00", "21:10")],
    );
    const { ledger } = await readDay(s, day);
    // Three hours of grace after the window's end.
    expect(ledger.rows.find((r) => r.at === at(day, "21:00", zone))).toEqual(
      expect.objectContaining({
        missedAfter: at(shiftDateKey(day, 1), "00:10", zone),
      }),
    );
    const plain = await callRoute<DayLedger>(historyGET, {
      method: "GET",
      route: "/api/medications/{id}/dose-history",
      params: { id: s.medication.id },
      query: { from: at(day, "00:00", zone), to: at(day, "23:59", zone) },
      auth: s.auth,
    });
    expect(plain.data.rows).toHaveLength(1);
    expect(plain.data.rows[0]).not.toHaveProperty("missedAfter");
  });
});

it("stores the skip of a dose the form was opened from, far ahead (#2279)", async () => {
  const zone = "Europe/Berlin";
  const day = "2026-11-10";
  const s = await setup(zone, new Date("2026-10-20T00:00:00Z"), ["21:15"]);
  const takenAt = at(day, "10:20", zone);
  const { ledger, window } = await readDay(s, day);
  const slots = openSlotsOf(ledger, window, takenAt);
  const chosen = slots.find(
    (x) => x.instant.toISOString() === at(day, "21:15", zone),
  );
  const said = attributeIntake({
    takenAt,
    slots: slotsForTake(slots, window, takenAt),
    skipped: true,
    countNear: true,
    chosen,
  });
  await post(s, { skipped: true, takenAt, ...slotFieldsOf(said) });
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { medicationId: s.medication.id },
    select: { scheduledFor: true, takenAt: true, skipped: true },
  });
  expect(rows).toEqual([
    {
      scheduledFor: new Date(at(day, "21:15", zone)),
      takenAt: null,
      skipped: true,
    },
  ]);
});

describe("random schedules, on days the clocks change (#2279)", () => {
  const DAYS: [string, string[]][] = [
    ["Europe/Berlin", ["2026-03-29", "2026-10-25", "2026-11-10"]],
    ["America/New_York", ["2026-03-08", "2026-11-01"]],
    ["America/Santiago", ["2026-09-06", "2026-04-04"]],
    ["Asia/Kathmandu", ["2026-06-10"]],
  ];

  it.each([
    { name: "default windows", seed: 1, own: false },
    { name: "own windows", seed: 2, own: true },
  ])(
    "the stored row is the dose the form names, $name",
    async ({ seed, own }) => {
      const random = seededRandom(seed);
      const below = (n: number) => Math.floor(random() * n);
      const wrong: string[] = [];
      let named = 0;
      for (let i = 0; i < 40; i++) {
        const [zone, days] = DAYS[i % DAYS.length];
        const day = days[below(days.length)];
        const step = random() < 0.5 ? 60 : 15;
        const minutes = [
          ...new Set(
            Array.from(
              { length: 1 + below(4) },
              () => below(1440 / step) * step,
            ),
          ),
        ].sort((a, b) => a - b);
        const times = minutes.map(minutesToHm);
        const addedAt =
          random() < 0.35
            ? Date.parse(at(day, minutesToHm(below(24) * 60), zone))
            : Date.parse(`${day}T00:00:00Z`) - 20 * DAY_MS;
        const s = await setup(
          zone,
          new Date(addedAt),
          times,
          own
            ? minutes.map((m) => ({
                timeOfDay: minutesToHm(m),
                start: minutesToHm(m),
                end: minutesToHm(Math.min(1439, m + 30)),
              }))
            : undefined,
        );
        const hm = minutesToHm(below(288) * 5);
        const taken = Date.parse(at(day, hm, zone));
        const all = [-1, 0, 1].flatMap((d) =>
          times.map((time) => ({
            at: Date.parse(at(shiftDateKey(day, d), time, zone)),
            answered: random() < 0.3,
          })),
        );
        for (const slot of all.filter((x) => x.answered)) {
          const instant = new Date(slot.at).toISOString();
          await post(s, {
            skipped: false,
            takenAt: instant,
            scheduledFor: instant,
          });
        }
        const before = await prisma.medicationIntakeEvent.findMany({
          where: { medicationId: s.medication.id },
          orderBy: { id: "asc" },
        });
        const skipped = random() < 0.3;
        const { said, stored, ledger, window } = await log(s, day, hm, skipped);
        const missedAfter = new Map(
          [...ledger.rows, ...(ledger.earlierSlots ?? [])].map((r) => [
            Date.parse(r.at),
            Date.parse(r.missedAfter ?? ""),
          ]),
        );
        const want = modelSlot(
          all
            .filter((x) => !x.answered)
            .map((x) => ({
              at: x.at,
              missedAfter: missedAfter.get(x.at) ?? Infinity,
            })),
          taken,
          window.dayStart.getTime(),
          addedAt,
        );
        const iso = want ? new Date(want.at).toISOString() : null;
        const gotIso = "slot" in said ? said.slot.instant.toISOString() : null;
        const label = `${zone} ${day} ${hm} [${times}] skip ${skipped}`;
        if (gotIso !== iso) wrong.push(`${label}: said ${gotIso}, not ${iso}`);
        if (iso) {
          named++;
          if (stored !== iso) wrong.push(`${label}: ${iso} stored ${stored}`);
        }
        const after = await prisma.medicationIntakeEvent.findMany({
          where: { id: { in: before.map((r) => r.id) } },
          orderBy: { id: "asc" },
        });
        // No dose already taken is touched by the new one.
        expect(after).toEqual(before);
      }
      expect(wrong).toEqual([]);
      expect(named).toBeGreaterThan(20);
    },
    180_000,
  );
});
