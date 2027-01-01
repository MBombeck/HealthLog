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
it("a take nobody named, two fixed plans", async () => {
  const plans = [
    { key: "D", time: "08:00" },
    { key: "M", time: "09:00", days: "MO,TH" },
  ];
  for (const [d, n] of [
    ["2026-03-28", "29"],
    ["2026-03-21", "22"],
    ["2026-07-04", "05"],
  ] as const)
    for (const clock of ["08:20", "09:55"])
      for (const named of [false, true]) {
        const day = `${d.slice(0, 8)}${n}`;
        const j = new Journey(`P6 ${day} ${clock} ${named}`);
        await j.start(`${d} 07:10`, plans);
        await j.take(`${d} 08:05`, { named: `${d} 08:00` });
        await j.see(`${day} ${clock}`);
        await j.take(`${day} ${clock}`, named ? { named: `${day} 08:00` } : {});
        await j.see(`${day} ${clock}`);
        await j.see(`${day} 10:30`);
      }
}, 600_000);
it("another plan added, the weekly dose undone", async () => {
  const D = { key: "D", time: "08:00" },
    W = { key: "W", time: "09:00", every: 7 },
    R = { key: "R", time: "12:00", every: 3 };
  const { wire } = await import("./kit");
  for (const [s, n] of [
    ["2026-10-18", "2026-10-25"],
    ["2026-07-01", "2026-07-08"],
  ] as const)
    for (const add of [true, false]) {
      const j = new Journey(`P7 ${n} ${add}`);
      await j.start(`${s} 00:00`, [D, W]);
      await j.take(`${s} 08:00`, { named: `${s} 08:00` });
      await j.take(`${s} 09:00`, { named: `${s} 09:00` });
      await j.see(`${n} 10:09`);
      if (add)
        await j.med(`${n} 10:10`, { schedules: [D, W, R].map(wire) }, "added");
      await j.see(`${n} 11:39`);
      const id = await j.take(`${n} 11:40`, { named: `${n} 09:00` });
      await j.see(`${n} 11:41`);
      await j.del(`${n} 11:42`, id);
      await j.see(`${n} 11:43`);
    }
}, 600_000);
