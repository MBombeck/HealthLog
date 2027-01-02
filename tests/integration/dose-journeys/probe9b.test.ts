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
import { getPrismaClient, truncateAllTables } from "../setup";
import { Journey } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const OUT = process.cwd() + "/journeys-out/N1.txt";
const two = (x: number) => String(x).padStart(2, "0");
const clock = (m: number) => `${two(Math.floor(m / 60) % 24)}:${two(m % 60)}`;
const stamp = (day: number, m: number) => {
  const d = day + Math.floor(m / 1440);
  return `2026-07-${two(d)} ${clock(((m % 1440) + 1440) % 1440)}`;
};
/** One dose taken near its time; the other plan's dose, some hours later, maybe past midnight: listed as due it must be reminded of. */
it("a dose the list asks for is reminded of", async () => {
  writeFileSync(OUT, "");
  for (const shape of ["weekly then weekday"])
    for (const [start, gap] of [
      [30, 1380],
      [30, 180],
      [30, 720],
      [30, 1320],
      [480, 60],
      [480, 300],
      [480, 900],
      [1290, 120],
      [1290, 180],
      [1290, 480],
      [1380, 90],
      [1380, 1380],
      [1410, 60],
    ])
      for (const off of [0, 4, -4, 50])
        for (const named of off === 4 ? [true, false] : [true]) {
          const first = clock(start!),
            second = clock((start! + gap!) % 1440);
          const day = 8,
            weekday = start! + gap! >= 1440 ? "TH" : "WE";
          const A = {
              weekly: { key: "A", time: first, every: 7 },
              daily: { key: "A", time: first },
            },
            B = {
              daily: { key: "B", time: second },
              weekday: { key: "B", time: second, days: weekday },
              weekly: { key: "B", time: second, every: 7 },
            };
          const plans =
            shape === "weekly then daily"
              ? [A.weekly, B.daily]
              : shape === "weekly then weekday"
                ? [A.weekly, B.weekday]
                : shape === "daily then weekly"
                  ? [A.daily, B.weekly]
                  : [A.weekly, B.weekly];
          const name = `N ${shape} ${first.replace(":", "")} ${second.replace(":", "")} off ${off} ${named ? "named" : "unnamed"}`;
          const j = new Journey(name);
          await j.start("2026-07-01 00:00", plans as any);
          const a = (n: number) => stamp(n, start!),
            b = (n: number) => stamp(n, start! + gap!);
          const acts: [string, string][] = [];
          for (let n = 1; n < day; n++) {
            if (n === 1 || (plans[0]!.key === "A" && !("every" in plans[0]!)))
              acts.push([a(n), a(n)]);
            if (n === 1 || shape === "weekly then daily")
              acts.push([b(n), b(n)]);
          }
          for (const [w, s] of acts.sort(([x], [y]) => (x < y ? -1 : 1)))
            await j.take(w, { named: s });
          await j.take(
            stamp(day, start! + off),
            named ? { named: a(day) } : {},
          );
          const due = b(day);
          let sent = "";
          let last: any;
          for (const m of [5, 35, 65, 125]) {
            last = await j.see(stamp(day, start! + gap! + m));
            sent += ` ${last.sent}`;
            if (m === 5 && !last.list.slice(4).startsWith(due.slice(5)))
              appendFileSync(
                OUT,
                `LIST   ${name}: at +5 the list says ${last.list}, due ${due}\n`,
              );
          }
          const isReminded = sent.includes(`@${due.slice(5)}`);
          appendFileSync(
            OUT,
            `${isReminded ? "ok    " : "SILENT"} ${name}: list ${last.list}, card ${last.card}, sent${sent.replace(/\s+/g, " ")}\n`,
          );
        }
}, 2_400_000);
