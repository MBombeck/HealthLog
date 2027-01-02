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
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { Journey } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const two = (x: number) => String(x).padStart(2, "0");
const clock = (m: number) => `${two(Math.floor(m / 60))}:${two(m % 60)}`;
const INJ = 14 * 60;
const DAY = 8;
/** An injection counted from the last dose (14:00) beside a daily tablet. One of them is taken; the other keeps its reminder. */
const run = (every: number, file: string) => async () => {
  const OUT = `${process.cwd()}/journeys-out/${file}.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  for (const gap of [-300, -60, -20, 20, 90, 300, 480]) {
    const tab = INJ + gap;
    const ticks: [string, number][] = [
      ["injection on time", INJ],
      ["injection 4 min late", INJ + 4],
      ["injection 50 min early", INJ - 50],
      ["injection 3 h early", INJ - 180],
      ["injection 2 h late", INJ + 120],
      ["injection exactly at the tablet's time", tab],
      ["injection 3 min after the tablet's time", tab + 3],
      ["injection 10 min before the tablet's time", tab - 10],
    ];
    for (const what of ["injection", "tablet"] as const)
      for (const [name, at] of what === "injection"
        ? ticks
        : ([
            ["tablet on time", tab],
            ["tablet 4 min late", tab + 4],
            ["tablet 50 min late", tab + 50],
            ["tablet 100 min late", tab + 100],
            ["tablet 3 h late", tab + 180],
          ] as [string, number][]))
        for (const way of ["named", "pin", "unnamed"] as const) {
          const d = (n: number, m: number) => `2026-07-${two(n)} ${clock(m)}`;
          await truncateAllTables(getPrismaClient());
          const j = new Journey(`P11 ${file}`);
          const last = DAY - every;
          await j.start(d(last, 0), [
            { key: "A", time: clock(INJ), every },
            { key: "B", time: clock(tab), days: "WE" },
          ]);
          const acts: [string, string][] = [];
          if (last === 1) acts.push([d(1, tab), d(1, tab)]);
          acts.push([d(last, INJ), d(last, INJ)]);
          for (const [w, s] of acts.sort(([x], [y]) => (x < y ? -1 : 1)))
            await j.take(w, { named: s });
          const before = await prisma.medicationIntakeEvent.count({
            where: {
              medicationId: j.id,
              deletedAt: null,
              takenAt: { not: null },
            },
          });
          vi.mocked(dispatchNotification).mockClear();
          const lab = await j.labels();
          const tell = async (from: number, to: number) => {
            for (let m = from; m < to; m += 15) {
              j.at(m < 1440 ? d(DAY, m) : d(DAY + 1, m - 1440));
              await (handleReminderCheck as any)([]);
            }
          };
          const quarter = Math.ceil(at / 15) * 15;
          await tell(Math.min(INJ, tab) - 15, quarter === at ? at : at);
          const slot = d(DAY, what === "injection" ? INJ : tab);
          const id = await j.take(
            d(DAY, at),
            way === "unnamed"
              ? {}
              : way === "pin"
                ? { pin: slot }
                : { named: slot },
          );
          const count =
            (await prisma.medicationIntakeEvent.count({
              where: {
                medicationId: j.id,
                deletedAt: null,
                takenAt: { not: null },
              },
            })) - before;
          const row = id
            ? await prisma.medicationIntakeEvent.findUnique({ where: { id } })
            : null;
          const n0 = vi.mocked(dispatchNotification).mock.calls.length;
          await tell(quarter + (quarter === at ? 15 : 0), 1440 + 120);
          const sent = vi
            .mocked(dispatchNotification)
            .mock.calls.map(
              ([p]: any, i) =>
                `${lab.get(p.metadata.scheduleId)}@${j.f(p.metadata.scheduledAt)}:${p.metadata.phase}${i < n0 ? "(before)" : ""}`,
            );
          const other =
              what === "injection"
                ? `fix${clock(tab)}@07-08`
                : `roll${every}@07-08`,
            own =
              what === "injection"
                ? `roll${every}@07-08`
                : `fix${clock(tab)}@07-08`;
          appendFileSync(
            OUT,
            `every ${every} | tablet ${clock(tab)} | ${name} | ${way} | stored ${count} on ${count ? j.f(row?.scheduledFor) : "-"} | other reminded ${sent.some((s) => s.startsWith(other)) ? "yes" : "NO"} | own again ${sent.some((s) => s.startsWith(own) && !s.includes("(before)")) ? "YES" : "no"} | ${sent.join(" ")}\n`,
          );
        }
  }
};
it("every 7", run(7, "R7"), 2_400_000);
