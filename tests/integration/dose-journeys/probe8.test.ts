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
/** A shorter rhythm after the last dose: is anybody ever asked again, and can the dose be answered? */
it("shorter rhythm", async () => {
  for (const [a, b] of [
    [14, 7],
    [14, 3],
    [14, 1],
    [7, 3],
    [7, 2],
    [7, 1],
    [3, 2],
    [3, 1],
    [2, 1],
    [7, 14],
    [1, 7],
  ])
    for (const day of ["05", "08"])
      for (const beside of [false, true]) {
        const j = new Journey(
          `S ${a} ${b} on ${day}${beside ? " beside daily" : ""}`,
        );
        const more = beside ? [{ key: "B", time: "20:00" }] : [];
        await j.start("2026-07-01 00:00", [
          { key: "A", time: "09:00", every: a },
          ...more,
        ]);
        await j.take("2026-07-01 09:00", { named: "2026-07-01 09:00" });
        for (let n = 1 + a; n < Number(day); n += a) {
          const d = `2026-07-${String(n).padStart(2, "0")}`;
          await j.take(`${d} 09:00`, { named: `${d} 09:00` });
        }
        await j.see(`2026-07-${day} 07:00`);
        await j.med(
          `2026-07-${day} 07:05`,
          {
            schedules: [{ key: "A", time: "09:00", every: b }, ...more].map(
              wire,
            ),
          },
          `${a} to ${b}`,
        );
        const n = Number(day);
        const two = (x: number) => String(x).padStart(2, "0");
        let s: any;
        for (const hm of [
          "07:10",
          "09:00",
          "09:05",
          "09:35",
          "10:05",
          "11:05",
          "13:05",
        ])
          s = await j.see(`2026-07-${day} ${hm}`);
        for (const hm of ["09:00", "09:05", "09:35", "10:05", "11:05"])
          s = await j.see(`2026-07-${two(n + 1)} ${hm}`);
        if (!s.list.endsWith("-"))
          await j.take(`2026-07-${two(n + 1)} 11:10`, {
            named: `2026-${s.list.slice(4)}`,
          });
        else await j.take(`2026-07-${two(n + 1)} 11:10`);
        await j.see(`2026-07-${two(n + 1)} 11:15`);
        for (const hm of ["09:00", "09:05", "09:35"])
          await j.see(`2026-07-${two(n + 2)} ${hm}`);
      }
}, 2_400_000);
