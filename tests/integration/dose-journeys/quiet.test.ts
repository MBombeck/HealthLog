import { appendFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, it, vi } from "vitest";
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
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { getPrismaClient, truncateAllTables } from "../setup";
import { Journey, wire } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const OUT = process.cwd() + "/journeys-out/QUIET";
const HOUR = 60;
const DAY = 1440;
const two = (x: number) => String(x).padStart(2, "0");
const at = (m: number) => {
  const d = new Date(Date.UTC(2026, 6, 1) + m * 60_000);
  return `2026-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
};
const T = 9 * HOUR;
const plan = (every: number) => [{ key: "A", time: "09:00", every }];
/** before = rhythm, after = new rhythm (or none), when = minutes after 07-01 09:00 */
type Case = {
  name: string;
  every: number;
  to?: number;
  change?: number;
  zero: number;
};
const CASES: Case[] = [];
for (const n of [1, 2, 3, 7, 14])
  CASES.push({ name: `every ${n}`, every: n, zero: T + n * DAY });
for (const [a, b] of [
  [14, 7],
  [14, 1],
  [7, 3],
  [7, 2],
  [7, 1],
  [3, 1],
  [2, 1],
  [1, 2],
  [1, 7],
  [2, 7],
  [3, 7],
  [7, 14],
] as const) {
  CASES.push({
    name: `${a} to ${b}, dose open`,
    every: a,
    to: b,
    change: T + a * DAY + 3 * HOUR,
    zero: T + a * DAY + 3 * HOUR,
  });
  if (a > 2)
    CASES.push({
      name: `${a} to ${b}, two days after the last dose`,
      every: a,
      to: b,
      change: T + 2 * DAY + 3 * HOUR,
      zero: T + Math.max(2 * DAY + 3 * HOUR, b * DAY),
    });
}
const begin = async (c: Case, tag: string) => {
  const j = new Journey(`QT ${c.name} ${tag}`);
  await j.start(at(0), plan(c.every));
  await j.take(at(T), { named: at(T) });
  return j;
};
const CHECK: [string, number][] = [
  ["1 h", HOUR],
  ["6 h", 6 * HOUR],
  ["24 h", DAY],
  ["2 d", 2 * DAY],
  ["3 d", 3 * DAY],
  ["7 d", 7 * DAY],
  ["15 d", 15 * DAY],
];
it("list, card, today and the tap", async () => {
  writeFileSync(OUT + "-tap.txt", "");
  for (const c of CASES)
    for (const [label, later] of CHECK) {
      const j = await begin(c, label);
      const now = c.zero + later;
      for (let d = DAY + 210; d < now; d += DAY) {
        if (c.change && d - DAY < c.change && c.change <= d)
          await j.med(at(c.change), { schedules: plan(c.to!).map(wire) });
        await j.nightly(at(d));
      }
      if (c.change && c.change > now - ((now - 210) % DAY))
        await j.med(at(c.change), { schedules: plan(c.to!).map(wire) });
      const s: any = await j.see(at(now));
      const named = s.list.endsWith("-") ? null : `2026-${s.list.slice(4)}`;
      await j.take(at(now + 1), named ? { named } : {});
      const row =
        j.userId &&
        (await getPrismaClient().medicationIntakeEvent.findFirst({
          where: {
            medicationId: j.id,
            deletedAt: null,
            takenAt: { not: null },
          },
          orderBy: { takenAt: "desc" },
        }));
      const n = await getPrismaClient().medicationIntakeEvent.count({
        where: { medicationId: j.id, deletedAt: null, takenAt: { not: null } },
      });
      const e: any = await j.see(at(now + 2));
      appendFileSync(
        OUT + "-tap.txt",
        `${c.name} | ${label} | now ${at(now).slice(5)} | list ${s.list.slice(4)} | card ${s.card} | today ${s.today || "-"} | tap ${named ? "named" : "unnamed"}: ${n === 2 ? "stored" : `NOT STORED (${n})`} on ${j.f((row as any)?.scheduledFor)} | next ${e.list.slice(4)}\n`,
      );
    }
}, 2_400_000);
it("reminders", async () => {
  writeFileSync(OUT + "-sent.txt", "");
  for (const c of CASES) {
    const j = await begin(c, "sent");
    const sent: string[] = [];
    let isChanged = !c.change;
    const end = Math.max(c.zero, T + c.every * DAY) + 16 * DAY;
    const ticks: number[] = [];
    for (let d = DAY; d < end; d += DAY)
      for (const m of [
        210,
        T - 30,
        T,
        T + 5,
        T + 35,
        T + 65,
        T + 95,
        T + 125,
        T + 185,
        T + 245,
        T + 365,
        T + 485,
        T + 725,
      ])
        ticks.push(d + m);
    for (const m of ticks) {
      if (!isChanged && m >= c.change!) {
        await j.med(at(c.change!), { schedules: plan(c.to!).map(wire) });
        isChanged = true;
      }
      if (m % DAY === 210) {
        await j.nightly(at(m));
        continue;
      }
      j.at(at(m));
      vi.mocked(dispatchNotification).mockClear();
      await (handleReminderCheck as any)([]);
      for (const [p] of vi.mocked(dispatchNotification).mock.calls as any)
        if (p.metadata?.medicationId === j.id)
          sent.push(
            `${at(m).slice(5)} for ${j.f(p.metadata.scheduledAt)} ${p.metadata.phase}`,
          );
    }
    appendFileSync(
      OUT + "-sent.txt",
      `${c.name} | ${sent.length} | first ${sent[0] ?? "-"} | last ${sent.at(-1) ?? "-"} | ${sent.join("; ")}\n`,
    );
  }
}, 2_400_000);
