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
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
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
/** The injection, then the tablet so many minutes later, and the other way round: both must be on record. */
const run =
  (file: string, order: "injection first" | "tablet first") => async () => {
    const OUT = `${process.cwd()}/journeys-out/${file}.txt`;
    writeFileSync(OUT, "");
    const prisma = getPrismaClient();
    const INJ = 14 * 60;
    for (const every of [3])
      for (const gap of [-60, 0, 20, 90])
        for (const off of [-50, 0, 7])
          for (const apart of [1, 5, 30, 60, 90, 119, 120, 121, 180])
            for (const [w1, w2] of [
              ["pin", "named"],
              ["pin", "pin"],
              ["pin", "unnamed"],
              ["named", "named"],
              ["unnamed", "unnamed"],
            ]) {
              const tab = INJ + gap,
                at = (order === "injection first" ? INJ : tab) + off,
                d = (m: number) => `2026-07-08 ${clock(m)}`;
              const first = two(8 - every);
              await truncateAllTables(getPrismaClient());
              const j = new Journey(`P14 ${file}`);
              await j.start(`2026-07-${first} 00:00`, [
                { key: "A", time: clock(INJ), every },
                { key: "B", time: clock(tab), days: "WE" },
              ]);
              if (every === 7)
                await j.take(`2026-07-01 ${clock(tab)}`, {
                  named: `2026-07-01 ${clock(tab)}`,
                });
              await j.take(`2026-07-${first} 14:00`, {
                named: `2026-07-${first} 14:00`,
              });
              const takes = () =>
                prisma.medicationIntakeEvent.count({
                  where: {
                    medicationId: j.id,
                    deletedAt: null,
                    takenAt: { not: null },
                  },
                });
              await j.see(d(at - 20));
              const n0 = await takes();
              const opt = (w: string, slot: number) =>
                w === "unnamed"
                  ? {}
                  : w === "pin"
                    ? { pin: d(slot) }
                    : { named: d(slot) };
              await j.take(
                d(at),
                opt(w1, order === "injection first" ? INJ : tab),
              );
              const a = (await takes()) - n0;
              await j.take(
                d(at + apart),
                opt(w2, order === "injection first" ? tab : INJ),
              );
              const b = (await takes()) - n0 - a;
              vi.mocked(dispatchNotification).mockClear();
              const lab = await j.labels();
              for (
                let m = Math.ceil((at + apart + 1) / 15) * 15;
                m < 1425;
                m += 15
              ) {
                j.at(d(m));
                await (handleReminderCheck as any)([]);
              }
              const sent = vi
                .mocked(dispatchNotification)
                .mock.calls.map(
                  ([p]: any) =>
                    `${lab.get(p.metadata.scheduleId)}:${p.metadata.phase}`,
                );
              const r = await j.see(d(1430));
              appendFileSync(
                OUT,
                `every ${every} | tablet ${clock(tab)} | ${order} ${off} min from its time | ${apart} min apart | ${w1} then ${w2} | first ${a} second ${b} | told ${sent.join(" ")} | list ${r.list} today ${r.today}\n`,
              );
            }
  };
it("both", run("D3a", "injection first"), 3_000_000);
