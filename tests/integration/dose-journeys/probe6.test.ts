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
import { Journey, wire } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const T = "09:00";
const K: Record<string, any> = {
  R14: { every: 14 },
  R7: { every: 7 },
  R3: { every: 3 },
  R2: { every: 2 },
  R1: { every: 1 },
  D: {},
  MWF: { days: "MO,WE,FR" },
};
const P = (k: string) => ({ key: k, time: T, ...K[k] });
/** Every change of kind for a single plan: last dose 07-01, changed on the day given, before or after the dose of that day. */
it("every change of kind", async () => {
  for (const a of Object.keys(K))
    for (const b of Object.keys(K))
      for (const [day, clock] of [
        ["05", "08:00"],
        ["08", "08:00"],
        ["08", "12:00"],
      ] as const)
        for (const ans of ["open", "taken", "skipped"]) {
          if (a === b || (ans !== "open" && clock === "08:00")) continue;
          const j = new Journey(
            `K ${a} ${b} ${day} ${clock.slice(0, 2)} ${ans}`,
          );
          await j.start("2026-07-01 00:00", [P(a)]);
          await j.take("2026-07-01 09:00", { named: "2026-07-01 09:00" });
          if (a === "D")
            for (const d of ["02", "03", "04", "05", "06", "07"])
              if (d < day)
                await j.take(`2026-07-${d} 09:05`, {
                  named: `2026-07-${d} 09:00`,
                });
          const s = await j.see(`2026-07-${day} ${clock}`);
          const open = s.list.endsWith("-") ? "9" : `2026-${s.list.slice(4)}`;
          if (ans !== "open") {
            if (open > `2026-07-${day} ${clock}`) continue;
            await j.take(`2026-07-${day} ${clock}`, {
              skip: ans === "skipped",
              named: open,
            });
            await j.see(`2026-07-${day} ${clock}`);
          }
          await j.med(
            `2026-07-${day} ${clock.slice(0, 2)}:05`,
            { schedules: [wire(P(b))] },
            `${a} to ${b}`,
          );
          await j.see(`2026-07-${day} ${clock.slice(0, 2)}:10`);
          await j.see(`2026-07-${day} 12:30`);
          const n = await j.see(`2026-07-${day} 12:40`);
          const next = `2026-${n.list.slice(4)}`;
          if (!n.list.endsWith("-") && next <= `2026-07-${day} 12:40`)
            await j.take(`2026-07-${day} 12:45`, { named: next });
          await j.see(`2026-07-${day} 12:50`);
          const e = String(Number(day) + 1).padStart(2, "0");
          await j.see(`2026-07-${e} 09:20`);
        }
}, 2_400_000);
