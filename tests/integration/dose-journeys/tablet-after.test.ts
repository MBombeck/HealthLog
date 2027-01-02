import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  clockOf,
  fromLast,
  later,
  onDays,
  start,
} from "../../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "../setup";
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});
it("tablet after the injection", async () => {
  const log: string[] = [];
  for (const every of [3, 7])
    for (const how of ["pin", "named"] as const)
      for (const inj of ["8 13:00", "8 13:10", "8 14:00", "8 14:07", "8 15:30"])
        for (const way of ["page", "batch"] as const)
          for (const named of [false, true])
            for (const gap of [
              1, 4, 5, 6, 10, 30, 52, 53, 60, 61, 90, 119, 120, 121, 180,
            ]) {
              await truncateAllTables(getPrismaClient());
              const j = await start(
                [fromLast(every, "14:00"), onDays("WE", "13:00")],
                every === 3
                  ? ["1 13:00", "2 14:00", "5 14:00"]
                  : ["1 13:00", "1 14:00"],
              );
              let a: any, b: any;
              try {
                a =
                  how === "pin"
                    ? await j.pin(inj, "8 14:00")
                    : await j.take("page", inj, "8 14:00");
              } catch (e) {
                a = { stored: "REFUSED" };
              }
              const when = clockOf(later(inj, gap) as any);
              try {
                b = await j.take(way, when, named ? "8 13:00" : undefined);
              } catch (e) {
                b = {
                  stored: "ERR " + String(e).slice(0, 60).replace(/\n/g, " "),
                };
              }
              log.push(
                `${b.stored === null ? "LOST" : "ok  "} every${every} ${how} ${inj} -> ${a.stored} | ${way} ${named ? "named" : "no name"} +${gap} ${when} -> ${b.stored}`,
              );
            }
  mkdirSync("journeys-out", { recursive: true });
  writeFileSync("journeys-out/TA.txt", log.join("\n") + "\n");
  expect(log.length).toBe(1200);
}, 1_800_000);
