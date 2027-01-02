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
import { appendFileSync, writeFileSync } from "node:fs";
import { getPrismaClient, truncateAllTables } from "../setup";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** One plan follows another, fixed and counted from the last dose: a late dose before the change and the next one after it both stay taken. */
it("plan after plan", async () => {
  const OUT = `${process.cwd()}/journeys-out/V25.txt`;
  writeFileSync(OUT, "");
  const A = (time: string | string[], more: object = {}) =>
    ({ key: "A", time, ...more }) as Plan;
  const pairs: [string, Plan, Plan][] = [];
  const fixed: [string, Plan][] = [
    ["daily 08", A("08:00")],
    ["daily 20", A("20:00")],
    ["WE 20", A("20:00", { days: "WE" })],
    ["08+20", A(["08:00", "20:00"])],
  ];
  const rolling: [string, Plan][] = [
    ["every 2 08", A("08:00", { every: 2 })],
    ["every 3 08", A("08:00", { every: 3 })],
    ["every 7 20", A("20:00", { every: 7 })],
  ];
  for (const [f, x] of fixed)
    for (const [r, y] of rolling) {
      pairs.push([`${f} to ${r}`, x, y]);
      pairs.push([`${r} to ${f}`, y, x]);
    }
  const later = (day: number, clock: string, min: number) =>
    new Date(
      Date.UTC(2026, 6, day, +clock.slice(0, 2), +clock.slice(3)) + min * 6e4,
    )
      .toISOString()
      .slice(0, 16)
      .replace("T", " ");
  const note = (s: any) =>
    `list ${s.list} card ${s.card} today ${s.today} missed [${s.missed}] extra [${s.extra}] counts ${s.adh}`;
  for (const [name, before, after] of pairs)
    for (const late of [2, 145, 210, 330])
      for (const first of ["named", "unnamed"])
        for (const next of [-90, 5, 110]) {
          await truncateAllTables(getPrismaClient());
          const j = new Journey("P25");
          const times = [before.time].flat() as string[];
          const gap = before.every ?? (before.days ? 7 : 1);
          const start = 8 - gap * Math.floor(7 / gap);
          await j.start(`2026-07-0${start} 00:00`, [before]);
          await getPrismaClient().session.updateMany({
            data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
          });
          let n = 0;
          for (let day = start; day < 8; day += gap)
            for (const t of times) {
              await j.take(later(day, t, 1), { named: later(day, t, 0) });
              n++;
            }
          for (const t of times.slice(0, -1)) {
            await j.take(later(8, t, 1), { named: later(8, t, 0) });
            n++;
          }
          const clock = times.at(-1)!;
          const at = later(8, clock, late);
          await j.see(later(8, clock, late - 1));
          await j.take(
            at,
            first === "named" ? { named: later(8, clock, 0) } : {},
          );
          n++;
          const one = await j.see(later(8, clock, late + 1));
          await j.med(
            later(8, clock, late + 30),
            { schedules: [wire(after)] },
            "change",
          );
          const two = await j.see(later(8, clock, late + 31));
          const due = /\d\d-\d\d \d\d:\d\d$/.exec(two.list)?.[0];
          if (!due) {
            appendFileSync(
              OUT,
              `NO NEXT DATE | ${name} | ${late} | ${first} | ${next} | ${note(two)}\n`,
            );
            continue;
          }
          const when = later(+due.slice(3, 5), due.slice(6), next);
          if (when <= later(8, clock, late + 31)) continue;
          await j.see(when);
          await j.take(when, { named: `2026-${due}` });
          n++;
          const three = await j.see(
            later(+due.slice(3, 5), due.slice(6), next + 1),
          );
          const four = await j.see(later(+due.slice(3, 5) + 1, "03:00", 0));
          const bad: string[] = [];
          const count = (s: any) => s.adh.split("/").map(Number);
          for (const [k, s, want] of [
            ["AFTER TAKE", one, n - 1],
            ["AFTER CHANGE", two, n - 1],
            ["AFTER NEXT", three, n],
            ["NEXT NIGHT", four, n],
          ] as [string, any, number][]) {
            const [t, m] = count(s);
            if (t !== want) bad.push(`${k} COUNTS ${t} OF ${want}`);
            if (m && !(k === "NEXT NIGHT" && times.length))
              bad.push(`${k} MISSED ${s.missed}`);
            if (String(s.extra)) bad.push(`${k} EXTRA ${s.extra}`);
            if (new RegExp(`${due}$`).test(s.list) && want === n)
              bad.push(`${k} ASKS AGAIN`);
          }
          appendFileSync(
            OUT,
            `${bad.join(" + ") || "ok"} | ${name} | first ${first} ${at.slice(5)} | next ${when.slice(5)} for ${due} | AFTER TAKE ${note(one)} | AFTER CHANGE ${note(two)} | AFTER NEXT ${note(three)} | NEXT NIGHT ${note(four)}\n`,
          );
        }
}, 3_500_000);
