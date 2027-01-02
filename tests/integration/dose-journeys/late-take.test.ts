import "./secondfirst.test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { getPrismaClient, truncateAllTables } from "../setup";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { callRoute } from "../../kit/call-route";
import { openActivityDoses } from "@/lib/push-relay/live-activity";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

/** A dose recorded late is answered: list, card, lock screen and reminder must not ask for it again. */
const day = (n: number) => `2026-07-${String(n).padStart(2, "0")}`;
const daily = (time: string | string[]): Plan => ({ key: "D", time });
const weekly = (time: string, every = 7): Plan => ({ key: "W", time, every });
type Case = {
  name: string;
  plans: Plan[];
  before: [number, string][];
  slot: string;
  at: string[];
};
const run = (time: string, from: number, to: number): [number, string][] =>
  Array.from({ length: to - from + 1 }, (_, i) => [from + i, time]);
const late = [
  `${day(7)} 21:30`,
  `${day(7)} 22:05`,
  `${day(7)} 22:30`,
  `${day(8)} 00:20`,
  `${day(8)} 00:50`,
];
const single: Case[] = [
  {
    name: "daily 21:00",
    plans: [daily("21:00")],
    before: run("21:00", 1, 6),
    slot: `${day(7)} 21:00`,
    at: late,
  },
  {
    name: "daily 08:00",
    plans: [daily("08:00")],
    before: run("08:00", 1, 8),
    slot: `${day(9)} 08:00`,
    at: [
      `${day(9)} 08:50`,
      `${day(9)} 09:35`,
      `${day(9)} 11:35`,
      `${day(9)} 13:00`,
    ],
  },
  {
    name: "twice daily",
    plans: [daily(["08:00", "20:00"])],
    before: [...run("08:00", 1, 8), ...run("20:00", 1, 8)],
    slot: `${day(9)} 08:00`,
    at: [`${day(9)} 09:35`, `${day(9)} 11:35`, `${day(9)} 13:30`],
  },
  {
    name: "Mon and Thu 09:00",
    plans: [{ key: "F", time: "09:00", days: "MO,TH" }],
    before: [
      [2, "09:00"],
      [6, "09:00"],
    ],
    slot: `${day(9)} 09:00`,
    at: [
      `${day(9)} 14:00`,
      `${day(10)} 08:00`,
      `${day(10)} 20:00`,
      `${day(11)} 09:30`,
    ],
  },
  {
    name: "weekly from the last dose",
    plans: [weekly("09:00")],
    before: [[1, "09:00"]],
    slot: `${day(8)} 09:00`,
    at: [
      `${day(8)} 10:30`,
      `${day(8)} 20:00`,
      `${day(9)} 08:00`,
      `${day(9)} 14:00`,
      `${day(11)} 09:30`,
    ],
  },
  {
    name: "every two days from the last dose",
    plans: [weekly("21:00", 2)],
    before: [
      [1, "21:00"],
      [3, "21:00"],
      [5, "21:00"],
    ],
    slot: `${day(7)} 21:00`,
    at: [`${day(7)} 22:30`, `${day(8)} 00:20`, `${day(8)} 14:00`],
  },
];
const beside: Case[] = [
  {
    name: "daily 21:00 beside weekly 09:00",
    plans: [daily("21:00"), weekly("09:00")],
    before: [[1, "09:00"], ...run("21:00", 1, 6)],
    slot: `${day(7)} 21:00`,
    at: late,
  },
  {
    name: "daily 08:00 beside weekly 13:00",
    plans: [daily("08:00"), weekly("13:00")],
    before: [[1, "13:00"], ...run("08:00", 1, 8)],
    slot: `${day(9)} 08:00`,
    at: [`${day(9)} 09:35`, `${day(9)} 11:35`],
  },
  {
    name: "twice daily beside every three days 13:00",
    plans: [daily(["08:00", "20:00"]), weekly("13:00", 3)],
    before: [[1, "13:00"], ...run("08:00", 1, 4), ...run("20:00", 1, 4)],
    slot: `${day(5)} 08:00`,
    at: [`${day(5)} 09:35`, `${day(5)} 11:35`],
  },
];

async function record(j: Journey, way: string, slot: string, at: string) {
  if (way === "page, named") return j.take(at, { named: slot });
  if (way === "page, no name") return j.take(at, {});
  j.at(at);
  const taken = j.t(at).toISOString();
  const res: any = await callRoute(
    bulkPOST as any,
    {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: j.auth,
      body: {
        entries: [
          {
            medicationId: j.id,
            skipped: false,
            idempotencyKey: `late-${at.replace(/\W/g, "")}`,
            takenAt: taken,
            scheduledFor:
              way === "batch, named" ? j.t(slot).toISOString() : taken,
          },
        ],
      },
    } as any,
  );
  j.w(`${at}  BATCH ${way} -> ${res.status}`);
}

function suite(cases: Case[]) {
  for (const c of cases)
    for (const at of c.at)
      for (const way of [
        "page, named",
        "page, no name",
        "batch, named",
        "batch, no name",
      ])
        it(`${c.name}, ${c.slot.slice(5)} taken ${at.slice(5)}, ${way}`, async () => {
          const j = new Journey(`LT ${c.name} ${at} ${way}`);
          await j.start(`${day(1)} 00:00`, c.plans);
          for (const [n, time] of [...c.before].sort(
            (a, b) => a[0] - b[0] || a[1].localeCompare(b[1]),
          ))
            await j.take(`${day(n)} ${time}`, { named: `${day(n)} ${time}` });
          await record(j, way, c.slot, at);
          const answered = j.f(j.t(c.slot));
          const rows = await getPrismaClient().medicationIntakeEvent.findMany({
            where: { medicationId: j.id, deletedAt: null, takenAt: j.t(at) },
          });
          const stored = rows.map((r) => j.f(r.scheduledFor));
          const asked: string[] = [];
          for (const min of [1, 30, 90, 180, 600]) {
            const when = new Date(+j.t(at) + min * 60_000)
              .toLocaleString("sv-SE", { timeZone: j.tz })
              .slice(0, 16);
            const s = await j.see(when);
            if (s.list.endsWith(answered))
              asked.push(`+${min} min list ${s.list}`);
            if (s.card.startsWith(answered))
              asked.push(`+${min} min card ${s.card}`);
            if (s.sent.includes(`@${answered}`))
              asked.push(`+${min} min reminder ${s.sent}`);
            const lock = await openActivityDoses(j.userId, new Date());
            if (lock.some((d) => j.f(d.scheduledFor) === answered))
              asked.push(`+${min} min lock screen`);
          }
          j.w(`RESULT stored ${stored} asked again ${JSON.stringify(asked)}`);
          // Recorded for this dose: nothing may ask for it again.
          expect(stored).toHaveLength(1);
          if (stored[0] === answered || way.endsWith("named"))
            expect(asked).toEqual([]);
        });
}
describe("one plan", () => suite(single));
describe("two plans", () => suite(beside));
