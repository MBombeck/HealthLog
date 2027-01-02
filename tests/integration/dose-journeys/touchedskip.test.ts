import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi
    .fn()
    .mockResolvedValue({
      dispatched: true,
      channelsAttempted: 1,
      channelsSucceeded: 1,
    }),
}));
import { mkdirSync, writeFileSync } from "node:fs";
import { getPrismaClient, truncateAllTables } from "../setup";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const P = (time: string, o: Partial<Plan> = {}): Plan =>
  ({ key: "D", time, ...o }) as Plan;
const d = (n: number) => `2026-07-${String(n).padStart(2, "0")}`;
const W = (t: string, key = "D") => P(t, { every: 7, key });
const F = (t: string, key = "E") => P(t, { key });
/** The plan is changed at noon of day 8; a tablet taken that morning, before the change, is entered afterwards. */
const changes: [string, Plan[], Plan[], string][] = [
  ["one weekly to another time", [W("08:00")], [W("09:00")], "09:00"],
  ["two weekly to one", [W("08:00"), W("20:00", "W")], [W("09:00")], "09:00"],
  [
    "two weekly, one time changed",
    [W("08:00"), W("20:00", "W")],
    [W("09:00"), W("20:00", "W")],
    "09:00",
  ],
  [
    "two weekly, second time changed",
    [W("08:00"), W("20:00", "W")],
    [W("08:00"), W("21:00", "W")],
    "08:00",
  ],
  [
    "weekly and daily to weekly",
    [W("08:00"), F("20:00")],
    [W("09:00")],
    "09:00",
  ],
  [
    "weekly and daily, weekly time changed",
    [W("08:00"), F("20:00")],
    [W("09:00"), F("20:00")],
    "09:00",
  ],
  [
    "weekly and daily, daily time changed",
    [W("08:00"), F("20:00")],
    [W("08:00"), F("21:00")],
    "08:00",
  ],
  ["one weekly to two", [W("09:00")], [W("09:00"), W("20:00", "W")], "09:00"],
  [
    "two weekly to one, same time",
    [W("09:00"), W("20:00", "W")],
    [W("09:00")],
    "09:00",
  ],
  ["daily to another time", [F("08:00")], [F("09:00")], "09:00"],
  ["two fixed to one", [F("08:00", "D"), F("10:00")], [F("09:00")], "09:00"],
];
/** A weekly dose skipped early, the plan changed, and the skip touched again afterwards by something a person or a phone does. */
it("an early skip touched after a plan change", async () => {
  const { callRoute } = await import("../../kit/call-route");
  const { PUT } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  const { POST: STATUS } = await import("@/app/api/medications/intake/route");
  const { POST: BULK } =
    await import("@/app/api/medications/intake/bulk/route");
  const log: string[] = [];
  const sets: [string, Plan[], [string, Plan[]][]][] = [
    [
      "weekly+daily",
      [W("09:00"), F("20:00")],
      [
        ["own time", [W("10:00"), F("20:00")]],
        ["other time", [W("09:00"), F("21:00")]],
      ],
    ],
    [
      "two weekly",
      [W("09:00"), W("20:00", "W")],
      [
        ["own time", [W("10:00"), W("20:00", "W")]],
        ["other time", [W("09:00"), W("21:00", "W")]],
      ],
    ],
    ["weekly alone", [W("09:00")], [["own time", [W("10:00")]]]],
  ];
  for (const [cn, from, tos] of sets)
    for (const [tn, to] of tos)
      for (const touch of [
        "nothing",
        "same skip again",
        "status skipped again",
        "batch skip again",
        "snooze",
        "nightly pass",
        "other dose edited",
      ]) {
        const j = new Journey(`PT2 ${cn} ${tn} ${touch}`);
        await j.start(`${d(1)} 00:00`, from);
        for (let n = 1; n < 8; n++)
          for (const p of from) {
            const s = `${d(n)} ${p.time}`;
            if ((!p.every || n === 1) && s < `${d(7)} 21:00`)
              await j.take(s, { named: s });
          }
        const slot = `${d(8)} 09:00`;
        const id = await j.take(`${d(7)} 21:00`, { named: slot, skip: true });
        await j.med(
          `${d(7)} 21:30`,
          { schedules: to.map((p) => wire(p)) },
          "plan change",
        );
        j.at(`${d(7)} 22:00`);
        let st: any = "-";
        const call = async (h: any, o: any) => {
          const r: any = await callRoute(h, { ...o, auth: j.auth } as any);
          st = r.status;
        };
        if (touch === "same skip again") {
          await j.take(`${d(7)} 22:00`, { named: slot, skip: true });
          st = "sent";
        }
        if (touch === "status skipped again")
          await call(STATUS, {
            method: "POST",
            route: "/api/medications/intake",
            body: { intakeId: id, status: "skipped" },
          });
        if (touch === "snooze")
          await call(STATUS, {
            method: "POST",
            route: "/api/medications/intake",
            body: { intakeId: id, status: "snoozed" },
          });
        if (touch === "batch skip again")
          await call(BULK, {
            method: "POST",
            route: "/api/medications/intake/bulk",
            body: {
              entries: [
                {
                  medicationId: j.id,
                  skipped: true,
                  idempotencyKey: `again-${j.id}`,
                  scheduledFor: j.t(slot).toISOString(),
                },
              ],
            },
          });
        if (touch === "nightly pass") await j.nightly(`${d(8)} 03:00`);
        if (touch === "other dose edited") {
          const o = await getPrismaClient().medicationIntakeEvent.findFirst({
            where: { medicationId: j.id, takenAt: { not: null } },
            orderBy: { takenAt: "desc" },
          });
          await call(PUT, {
            method: "PUT",
            route: "/api/medications/{id}/intake/{eventId}",
            params: { id: j.id, eventId: o!.id },
            body: { takenAt: new Date(+o!.takenAt! - 6e4).toISOString() },
          });
        }
        const row = await getPrismaClient().medicationIntakeEvent.findUnique({
          where: { id },
        });
        const out: string[] = [];
        let again = false;
        for (const w of [`${d(8)} 11:00`, `${d(9)} 10:30`]) {
          const r: any = await j.see(w);
          out.push(`list ${r.list} today ${r.today}`);
          if ([r.list, r.card].some((x: string) => /07-08 (09|10):00/.test(x)))
            again = true;
        }
        log.push(
          `${again ? "ASKS AGAIN" : "ok        "} ${cn} | ${tn} | ${touch} (${st}) | touched ${row ? j.f(row.updatedAt) : "gone"} | ${out.join(" || ")}`,
        );
      }
  mkdirSync("journeys-out", { recursive: true });
  writeFileSync("journeys-out/PS.txt", log.join("\n") + "\n");
  expect(log.length).toBe(35);
}, 1_800_000);
