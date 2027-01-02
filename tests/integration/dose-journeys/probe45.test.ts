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
import { PUT as medPUT } from "@/app/api/medications/[id]/route";
import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("a missed dose and a change in the evening", async () => {
  const OUT = `${process.cwd()}/journeys-out/X45.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const say = (x: string) => appendFileSync(OUT, x + "\n");
  let n = 0;
  const rows = async (j: Journey, tag: string) => {
    for (const r of await prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: j.id,
        deletedAt: null,
        scheduledFor: { gt: new Date(Date.now() - 3 * 864e5) },
      },
      orderBy: { scheduledFor: "asc" },
    }))
      say(
        `      ${tag} row ${j.f(r.scheduledFor)} taken ${r.takenAt ? j.f(r.takenAt) : "-"} ${r.skipped ? "skipped" : ""} ${(r as any).attributionSource} ${(r as any).source}`,
      );
  };
  const see = async (j: Journey, t: string) => {
    const s = await j.see(t);
    say(
      `   ${t} | today ${s.today} | list ${s.list.slice(4)} | counts ${s.adh} | extra ${s.extra || "-"}`,
    );
  };
  const bulk = async (j: Journey, t: string, slot?: string) => {
    vi.setSystemTime(j.t(t));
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
              idempotencyKey: `v42-${++n}`,
              skipped: false,
              takenAt: new Date().toISOString(),
              ...(slot && { scheduledFor: j.t(slot).toISOString() }),
            },
          ],
        },
      } as any,
    );
    say(
      `   ${t} bulk ${slot ?? "no name"} -> ${JSON.stringify(r.data?.entries?.[0] ?? r).slice(0, 160)}`,
    );
  };
  const change = async (j: Journey, t: string, schedules: unknown[]) => {
    vi.setSystemTime(j.t(t));
    const r: any = await callRoute(
      medPUT as any,
      {
        method: "PUT",
        route: "/api/medications/{id}",
        params: { id: j.id },
        auth: j.auth,
        body: { schedules },
      } as any,
    );
    say(
      `   ${t} change -> ${r.status} ${r.status > 299 ? JSON.stringify(r).slice(0, 300) : ""}`,
    );
  };
  let title0 = "";
  const run = async (
    title: string,
    from: string,
    plans: any[],
    f: (j: Journey) => Promise<void>,
  ) => {
    await truncateAllTables(prisma);
    const j = new Journey("Xl");
    await j.start(from, plans as Plan[]);
    title0 = title;
    await f(j);
  };
  for (const first of ["named", "pin"])
    for (const second of ["named", "pin"])
      for (const gave of ["now", "slot", "slot+3"])
        for (const gap of ["17:20", "20:37"]) {
          const tt = (slot: string) =>
            gave === "now"
              ? {}
              : {
                  taken:
                    gave === "slot"
                      ? slot
                      : slot.slice(0, 14) +
                        String(+slot.slice(14) + 3).padStart(2, "0"),
                };
          await run(
            `weekly 00:30 to 01:30, open | first ${first}, second ${second} gave ${gave} at ${gap}`,
            "2026-06-24 00:00",
            [{ key: "A", every: 7, time: "00:30" }],
            async (j) => {
              for (const d of ["06-24", "07-01"])
                await j.take(`2026-${d} 00:33`, { named: `2026-${d} 00:30` });
              await change(j, "2026-07-09 13:10", [
                wire({ key: "A", every: 7, time: "01:30" } as any),
              ]);
              const r1 = await j.take("2026-07-09 17:17", {
                [first]: "2026-07-08 01:30",
              });
              const r2 = await j.take(`2026-07-09 ${gap}`, {
                [second]: "2026-07-08 01:30",
                ...tt("2026-07-08 01:30"),
              });
              say(
                `${r1 === r2 ? "ok" : r2 ? "TWO DOSES" : second === "pin" ? "ok refused" : "REFUSED"} | ${title0}`,
              );
              await rows(j, "after");
              await see(j, "2026-07-09 20:40");
            },
          );
          await run(
            `daily from the last 08:00 to 09:00, open | first ${first}, second ${second} gave ${gave} at ${gap}`,
            "2026-07-01 00:00",
            [{ key: "A", every: 1, time: "08:00" }],
            async (j) => {
              for (let d = 1; d < 8; d++)
                await j.take(`2026-07-0${d} 08:03`, {
                  named: `2026-07-0${d} 08:00`,
                });
              await change(j, "2026-07-08 09:40", [
                wire({ key: "A", every: 1, time: "09:00" } as any),
              ]);
              const r1 = await j.take("2026-07-08 16:35", {
                [first]: "2026-07-08 09:00",
              });
              const r2 = await j.take(`2026-07-08 ${gap}`, {
                [second]: "2026-07-08 09:00",
                ...tt("2026-07-08 09:00"),
              });
              say(
                `${r1 === r2 ? "ok" : r2 ? "TWO DOSES" : second === "pin" ? "ok refused" : "REFUSED"} | ${title0}`,
              );
              await rows(j, "after");
              await see(j, "2026-07-08 20:40");
            },
          );
          await run(
            `no change, weekly 00:30, late | first ${first}, second ${second} gave ${gave} at ${gap}`,
            "2026-06-24 00:00",
            [{ key: "A", every: 7, time: "00:30" }],
            async (j) => {
              for (const d of ["06-24", "07-01"])
                await j.take(`2026-${d} 00:33`, { named: `2026-${d} 00:30` });
              const r1 = await j.take("2026-07-09 17:17", {
                [first]: "2026-07-08 00:30",
              });
              const r2 = await j.take(`2026-07-09 ${gap}`, {
                [second]: "2026-07-08 00:30",
                ...tt("2026-07-08 00:30"),
              });
              say(
                `${r1 === r2 ? "ok" : r2 ? "TWO DOSES" : second === "pin" ? "ok refused" : "REFUSED"} | ${title0}`,
              );
              await rows(j, "after");
              await see(j, "2026-07-09 20:40");
            },
          );
        }
}, 3_500_000);
