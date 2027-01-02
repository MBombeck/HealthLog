import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
import { mkdirSync, writeFileSync } from "node:fs";
import { getPrismaClient, truncateAllTables } from "../setup";
import { callRoute } from "../../kit/call-route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { GET as listGET } from "@/app/api/medications/route";
import { Journey } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** One plan "every N days after the last dose", kept to for three doses, then the due dose is taken by its name. */
it("the due dose of a plan every N days", async () => {
  const log: string[] = [];
  const day = (d: number) => `2026-07-${String(d).padStart(2, "0")}`;
  for (const every of [1, 2, 3, 4, 5, 7])
    for (const off of [0, 3, 40])
      for (const late of [0, 5, 30, 120, 600])
        for (const way of ["single", "batch"]) {
          const j = new Journey(`EN ${every} ${off} ${late} ${way}`);
          await j.start(`${day(1)} 00:00`, [
            { key: "R", time: "09:00", every },
          ]);
          const clock = `09:${String(off).padStart(2, "0")}`;
          for (let k = 0; k < 3; k++)
            await j.take(`${day(1 + k * every)} ${clock}`, {
              named: `${day(1 + k * every)} 09:00`,
            });
          const due = `${day(1 + 3 * every)} 09:00`;
          j.at(due);
          const now = new Date(Date.now() + late * 60_000);
          vi.setSystemTime(now);
          const iso = now.toISOString(),
            slot = j.t(due).toISOString();
          const read = async () => {
            const l: any = await callRoute(
              listGET as any,
              { method: "GET", route: "/api/medications", auth: j.auth } as any,
            );
            return (l.data as any[])
              .find((x) => x.id === j.id)
              ?.nextDueAt?.slice(5, 16);
          };
          const before = await read();
          let a = "";
          if (way === "single") {
            const r: any = await callRoute(
              intakePOST as any,
              {
                method: "POST",
                route: "/api/medications/{id}/intake",
                params: { id: j.id },
                auth: j.auth,
                headers: { "idempotency-key": `journey-en-${log.length}` },
                body: { skipped: false, takenAt: iso, scheduledFor: slot },
              } as any,
            );
            a = `${r.status}${r.data?.alreadyTaken ? " already" : ""}`;
          } else {
            const r: any = await callRoute(
              bulkPOST as any,
              {
                method: "POST",
                route: "/api/medications/intake/bulk",
                auth: j.auth,
                body: {
                  entries: [
                    {
                      medicationId: j.id,
                      skipped: false,
                      idempotencyKey: `journey-en-${log.length}`,
                      takenAt: iso,
                      scheduledFor: slot,
                    },
                  ],
                },
              } as any,
            );
            a = `${r.status} ${r.data?.entries?.[0]?.status}`;
          }
          const n = await getPrismaClient().medicationIntakeEvent.count({
            where: {
              medicationId: j.id,
              deletedAt: null,
              takenAt: { not: null },
            },
          });
          log.push(
            `${n === 4 ? "ok  " : "LOST"} | every ${every} | taken ${off} min after the time each day | due dose ${late} min late | ${way} | ${a} | takes ${n} | list ${before} -> ${await read()}`,
          );
        }
  mkdirSync("journeys-out", { recursive: true });
  writeFileSync("journeys-out/EN.txt", log.join("\n") + "\n");
  expect(log.length).toBe(180);
}, 900_000);
