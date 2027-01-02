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
const A = (time: string | string[], o: any = {}) => ({ key: "A", time, ...o });
/** A take moved by a change of kind must be the dose of the plan, and only that one. */
it("handover", async () => {
  const after: Record<string, any[]> = {
    D20: [A("20:00")],
    D0920: [A(["09:00", "20:00"])],
    D1220: [A(["12:00", "20:00"])],
    W20: [A("20:00", { days: "WE,SA" })],
    D09: [A("09:00")],
  };
  for (const how of [
    "nothing",
    "extra",
    "due",
    "extra and due",
    "early two days",
    "skip",
    "due undone",
  ])
    for (const [k, plans] of Object.entries(after))
      for (const other of ["", "D08", "R3"]) {
        const j = new Journey(`H ${how} ${k} ${other || "alone"}`);
        const beside =
          other === "D08"
            ? [{ key: "B", time: "08:00" }]
            : other === "R3"
              ? [{ key: "B", time: "13:00", every: 3 }]
              : [];
        await j.start("2026-07-01 00:00", [
          A("09:00", { every: 7 }),
          ...beside,
        ] as any);
        await j.take("2026-07-01 09:00", { named: "2026-07-01 09:00" });
        if (other)
          await j.take(
            other === "D08" ? "2026-07-01 08:00" : "2026-07-01 13:00",
            {
              named: other === "D08" ? "2026-07-01 08:00" : "2026-07-01 13:00",
            },
          );
        const day =
          how === "early two days"
            ? "06"
            : how === "extra" || how === "nothing"
              ? "04"
              : "08";
        const d = `2026-07-${day}`;
        if (other === "D08")
          await j.take(`${d} 08:01`, { named: `${d} 08:00` });
        await j.see(`${d} 09:05`);
        let id = "";
        if (how.startsWith("extra"))
          await j.take(`${d} 09:10`, { extra: true });
        if (how === "skip")
          await j.take(`${d} 09:20`, { skip: true, named: `${d} 09:00` });
        if (how === "early two days")
          id = await j.take(`${d} 09:20`, { named: "2026-07-08 09:00" });
        if (how.includes("due"))
          id = await j.take(`${d} 09:30`, { named: `${d} 09:00` });
        await j.see(`${d} 10:00`);
        await j.med(
          `${d} 10:05`,
          { schedules: [...plans, ...beside].map(wire) },
          `to ${k}`,
        );
        await j.see(`${d} 10:10`);
        if (how === "due undone") await j.del(`${d} 10:15`, id);
        await j.see(`${d} 12:30`);
        await j.see(`${d} 20:30`);
        const n = String(Number(day) + 1).padStart(2, "0");
        await j.see(`2026-07-${n} 09:30`);
        await j.see(`2026-07-${n} 20:30`);
        await j.see("2026-07-08 21:00");
      }
}, 2_400_000);
