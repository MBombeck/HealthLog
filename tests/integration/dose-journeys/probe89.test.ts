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
import { appendFileSync, writeFileSync } from "node:fs";
import { getPrismaClient, truncateAllTables } from "../setup";
import { callRoute } from "../../kit/call-route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("real takes of an old picture", async () => {
  const OUT = `${process.cwd()}/journeys-out/X89-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const day = (d: number, t: string) =>
    `2026-07-${String(d).padStart(2, "0")} ${t}`;
  const CHANGES = {
    "no change": [1, "09:00"],
    "1 to 2": [2, "09:00"],
    "1 to 3": [3, "09:00"],
    "09:00 to 08:00": [1, "08:00"],
    "1 to 2 and 08:00": [2, "08:00"],
  } as const;
  for (const [change, [every, time]] of Object.entries(CHANGES))
    for (const beside of ["alone", "fixed 13:00", "counted 13:00"])
      for (const pinned of [false, true])
        for (const way of [
          "batch",
          "one by one",
          "newest first",
          "batch newest first",
          "list today, then yesterday",
          "list today, then both before",
        ]) {
          const other =
            beside === "alone"
              ? []
              : [
                  {
                    key: "B",
                    time: "13:00",
                    ...(beside.startsWith("counted") && { every: 1 }),
                  },
                ];
          const j = new Journey(`x89-${++n}`);
          await j.start(day(1, "00:00"), [
            { key: "A", time: "09:00", every: 1 },
            ...other,
          ]);
          await j.take(day(1, "09:00"), { named: day(1, "09:00") });
          if (other.length) {
            await j.take(day(1, "13:00"), { named: day(1, "13:00") });
          }
          if (change !== "no change")
            await j.med(day(2, "12:00"), {
              schedules: [wire({ key: "A", time, every }), ...other.map(wire)],
            });
          for (const d of [3, 4]) await j.nightly(day(d, "03:30"));
          const before = new Set(
            (
              await prisma.medicationIntakeEvent.findMany({
                where: { medicationId: j.id },
              })
            )
              .filter((x) => x.takenAt)
              .map((x) => x.id),
          );
          const go: string[] = [];
          const wanted: string[] = [];
          const entry = (d: number, pin: boolean) => ({
            medicationId: j.id,
            scheduledFor: j.t(day(d, "09:00")).toISOString(),
            ...(pin && {
              forceSlotInstant: j.t(day(d, "09:00")).toISOString(),
            }),
            takenAt: j.t(day(d, "09:05")).toISOString(),
            idempotencyKey: `x89-${n}-${d}`,
          });
          const send = async (days: number[], pin: boolean) => {
            const r: any = await callRoute(
              bulkPOST as any,
              {
                method: "POST",
                route: "/api/medications/intake/bulk",
                auth: j.auth,
                body: { entries: days.map((d) => entry(d, pin)) },
              } as any,
            );
            const t = JSON.stringify(r.data ?? r.error ?? "");
            go.push(
              `${r.status}:${[...t.matchAll(/"status":"([a-zA-Z_]+)"/g)].map((x) => x[1]).join("+")}${t.includes("force_slot") ? " force_slot" : ""}`,
            );
            const again = (r.data?.entries ?? r.data?.results ?? [])
              .map((e: any, i: number) =>
                JSON.stringify(e).includes("force_slot")
                  ? days[e.index ?? i]!
                  : 0,
              )
              .filter(Boolean);
            if (pin && again.length) await send(again, false);
          };
          vi.setSystemTime(j.t(day(4, "10:00")));
          const s: any = await j.see(day(4, "10:00"));
          try {
            if (way.startsWith("list")) {
              const l = `2026-${s.list.slice(4).trim()}`;
              wanted.push("07-04 10:00");
              await j.take(day(4, "10:00"), { named: l });
              vi.setSystemTime(j.t(day(4, "18:00")));
              for (const d of way.endsWith("yesterday") ? [3] : [2, 3]) {
                wanted.push(`07-0${d} 09:05`);
                await send([d], pinned);
              }
            } else {
              wanted.push("07-02 09:05", "07-03 09:05", "07-04 09:05");
              const days = way.includes("newest") ? [4, 3, 2] : [2, 3, 4];
              if (way.startsWith("batch")) await send(days, pinned);
              else for (const d of days) await send([d], pinned);
            }
          } catch (e) {
            go.push(`ERROR ${String(e).slice(0, 90)}`);
          }
          const rows = (
            await prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                deletedAt: null,
                takenAt: { not: null },
              },
              orderBy: [{ takenAt: "asc" }, { id: "asc" }],
            })
          )
            .filter((x) => !before.has(x.id))
            .map((x) => [j.f(x.scheduledFor), j.f(x.takenAt)]);
          const lost = wanted.filter((w) => !rows.some((r) => r[1] === w));
          const e: any = await j.see(day(4, "20:00"));
          appendFileSync(
            OUT,
            `${lost.length ? "LOST " + lost.length : rows.length > wanted.length ? "DOUBLE" : "ok"} | ${change} | ${beside} | ${pinned ? "pinned" : "named"} | ${way} | list ${s.list.slice(4)} | ${go.join(" , ")} | stored ${rows.length}: ${rows.map((r) => r.join("@")).join(", ")} | lost ${lost.join(", ")} | next ${e.list.slice(4)} ${e.card}\n`,
          );
        }
}, 2_400_000);
