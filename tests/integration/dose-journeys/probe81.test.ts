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
it("card names another date than the list", async () => {
  const OUT = `${process.cwd()}/journeys-out/X81-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const two = (x: number) => String(x).padStart(2, "0");
  const day = (d: number, t: string) => `2026-07-${two(d)} ${t}`;
  for (const [from, to] of [
    [1, 2],
    [1, 3],
    [1, 7],
    [2, 3],
    [2, 1],
  ] as const)
    for (const change of ["12:00", "21:00", "08:00"])
      for (const after of [0, 1, 2, 3, 4, 5])
        for (const way of [
          "card",
          "list",
          "card then list",
          "none",
          "skip card",
        ]) {
          const j = new Journey(`x81-${++n}`);
          await j.start(day(1, "00:00"), [
            { key: "A", time: "09:00", every: from },
          ]);
          await j.take(day(1, "09:00"), { named: day(1, "09:00") });
          const c = 1 + from;
          await j.med(day(c, change), {
            schedules: [wire({ key: "A", time: "09:00", every: to })],
          });
          for (let d = c + 1; d <= c + after; d++)
            await j.nightly(day(d, "03:30"));
          const now = day(c + after, "22:00");
          const s: any = await j.see(now);
          const list = s.list.slice(4).trim();
          const card = String(s.card).slice(0, 11);
          const line = `${from} to ${to} at ${change} | +${after} d | ${way} | list ${list} card ${s.card}`;
          const go: string[] = [];
          try {
            const tap = async (at: string, who: string, extra: object = {}) => {
              if (/^\d/.test(who)) {
                const r: any = await j.take(at, {
                  named: `2026-${who}`,
                  ...extra,
                });
                go.push(String(r?.status ?? r ?? ""));
              }
            };
            if (way === "card") await tap(now, card);
            if (way === "list") await tap(now, list);
            if (way === "card then list") {
              await tap(now, card);
              const m: any = await j.see(day(c + after, "22:02"));
              const l2 = m.list.slice(4).trim();
              go.push(`then list ${l2}`);
              if (/^\d/.test(l2) && `2026-${l2}` <= now)
                await tap(day(c + after, "22:03"), l2);
            }
            if (way === "none") await j.take(now);
            if (way === "skip card") {
              const r = await callRoute(
                intakePOST as any,
                {
                  method: "POST",
                  route: "/api/medications/{id}/intake",
                  params: { id: j.id },
                  auth: j.auth,
                  body: {
                    skipped: true,
                    scheduledFor: j.t(`2026-${card}`).toISOString(),
                  },
                } as any,
              );
              go.push(String(r.status));
            }
          } catch (e) {
            go.push(`ERROR ${String(e).slice(0, 120)}`);
          }
          const e: any = await j.see(day(c + after, "22:05"));
          const rows = (
            await prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                deletedAt: null,
                OR: [{ takenAt: { not: null } }, { skipped: true }],
              },
              orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
            })
          )
            .slice(1)
            .map((x) => `${j.f(x.scheduledFor)}${x.skipped ? "S" : ""}`);
          appendFileSync(
            OUT,
            `${line} | ${go.join(" ")} | stored ${rows.length}: ${rows.join(", ")} | after list ${e.list.slice(4)} card ${e.card} missed ${e.missed}\n`,
          );
        }
}, 2_400_000);
