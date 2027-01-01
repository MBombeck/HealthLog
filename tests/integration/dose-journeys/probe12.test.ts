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
/** The injection recorded at exactly the tablet's time: does the tablet stay asked for? */
it("exactly at the tablet's time", async () => {
  for (const [name, o] of [
    ["pin", { pin: "2026-07-08 14:00" }],
    ["named", { named: "2026-07-08 14:00" }],
    ["unnamed", {}],
    ["pin one minute later", { pin: "2026-07-08 14:00", late: true }],
  ] as [string, any][])
    for (const both of [false, true]) {
      const j = new Journey(`P12 ${name}${both ? " then the tablet" : ""}`);
      await j.start("2026-07-05 00:00", [
        { key: "A", time: "14:00", every: 3 },
        { key: "B", time: "14:20", days: "WE" },
      ]);
      await j.take("2026-07-05 14:00", { named: "2026-07-05 14:00" });
      await j.see("2026-07-08 13:55");
      await j.see("2026-07-08 14:05");
      const { late, ...opt } = o;
      await j.take(late ? "2026-07-08 14:21" : "2026-07-08 14:20", opt);
      await j.see("2026-07-08 14:25");
      if (both) await j.take("2026-07-08 14:26", { named: "2026-07-08 14:20" });
      for (const t of ["14:55", "15:30", "18:30"])
        await j.see(`2026-07-08 ${t}`);
    }
}, 600_000);
