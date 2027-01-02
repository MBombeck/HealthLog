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
const two = (x: number) => String(x).padStart(2, "0");
const clock = (m: number) => `${two(Math.floor(m / 60))}:${two(m % 60)}`;
/** The injection is recorded, then the tablet: both must be on record. And the other way round. */
const run = (file: string, every: number, gaps: number[]) => async () => {
  const OUT = `${process.cwd()}/journeys-out/${file}.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const INJ = 14 * 60;
  for (const gap of gaps) {
    const tab = INJ + gap;
    for (const seen of [false, true])
      for (const [iname, at] of [
        ["3 h early", INJ - 170],
        ["50 min early", INJ - 50],
        ["on time", INJ],
        ["4 min late", INJ + 4],
        ["at the tablet's time", tab],
        ["10 min before the tablet", tab - 10],
        ["10 min after the tablet", tab + 10],
      ] as [string, number][])
        for (const iway of ["pin", "named", "unnamed"])
          for (const [tname, tadd, tway] of [
            ["6 min", 6, "named"],
            ["6 min", 6, "unnamed"],
            ["6 min", 6, "pin"],
            ["60 min", 60, "named"],
            ["60 min", 60, "unnamed"],
            ["before", -3, "named"],
          ] as [string, number, string][]) {
            const d = (m: number) => `2026-07-08 ${clock(m)}`;
            const first = two(8 - every);
            await truncateAllTables(getPrismaClient());
            const j = new Journey(`P13 ${file}`);
            await j.start(`2026-07-${first} 00:00`, [
              { key: "A", time: clock(INJ), every },
              { key: "B", time: clock(tab), days: "WE" },
            ]);
            await j.take(`2026-07-${first} 14:00`, {
              named: `2026-07-${first} 14:00`,
            });
            if (every === 7)
              await j.take(`2026-07-01 ${clock(tab)}`, {
                named: `2026-07-01 ${clock(tab)}`,
              });
            const takes = () =>
              prisma.medicationIntakeEvent.count({
                where: {
                  medicationId: j.id,
                  deletedAt: null,
                  takenAt: { not: null },
                },
              });
            if (seen) await j.see(d(Math.min(at, tab) - 30));
            const n0 = await takes();
            const inj = async () => {
              await j.take(
                d(at),
                iway === "unnamed"
                  ? {}
                  : iway === "pin"
                    ? { pin: d(INJ) }
                    : { named: d(INJ) },
              );
            };
            const tablet = async (m: number) => {
              await j.take(
                d(m),
                tway === "unnamed"
                  ? {}
                  : tway === "pin"
                    ? { pin: d(tab) }
                    : { named: d(tab) },
              );
            };
            let a = 0,
              b = 0;
            if (tname === "before") {
              if (Math.abs(at - (tab - 3)) > 600 || tab - 3 >= at) {
                await tablet(Math.min(tab, at) - 3);
                b = (await takes()) - n0;
                await inj();
                a = (await takes()) - n0 - b;
              } else {
                await tablet(tab - 3);
                b = (await takes()) - n0;
                await inj();
                a = (await takes()) - n0 - b;
              }
            } else {
              await inj();
              a = (await takes()) - n0;
              await tablet(Math.max(at, tab) + tadd);
              b = (await takes()) - n0 - a;
            }
            const r = await j.see(d(Math.min(1430, Math.max(at, tab) + 120)));
            appendFileSync(
              OUT,
              `every ${every} | tablet ${clock(tab)} | ${seen ? "seen" : "not seen"} | injection ${iname} ${iway} | tablet ${tname} ${tway} | injection ${a} tablet ${b} | list ${r.list} today ${r.today}\n`,
            );
          }
  }
};
it("both", run("I3a", 3, [-60, -20]), 2_400_000);
