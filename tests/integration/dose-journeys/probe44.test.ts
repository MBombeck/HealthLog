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
  const OUT = `${process.cwd()}/journeys-out/X44.txt`;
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
  for (const old of [
    { key: "A", every: 7, time: "08:00" },
    { key: "A", every: 14, time: "08:00" },
    { key: "A", days: "WE", time: "08:00" },
  ] as any[])
    for (const taken of ["08:10", "09:30", "07:20"])
      for (const gap of [0, 1, 2])
        for (const [days, time] of [
          ["TH", "18:00"],
          ["TH", "08:00"],
          ["FR", "18:00"],
          ["SA", "08:00"],
          ["SU", "08:00"],
          ["TU", "18:00"],
          ["WE", "18:00"],
        ] as const) {
          await truncateAllTables(prisma);
          const j = new Journey("Xk");
          await j.start("2026-06-24 00:00", [old as Plan]);
          if (!old.every || old.every === 7) {
            await j.take("2026-06-24 08:03", { named: "2026-06-24 08:00" });
            await j.take("2026-07-01 08:03", { named: "2026-07-01 08:00" });
          } else
            await j.take("2026-06-24 08:03", { named: "2026-06-24 08:00" });
          await j.take(`2026-07-08 ${taken}`, { named: "2026-07-08 08:00" });
          const at = `2026-07-${String(8 + gap).padStart(2, "0")} 11:40`;
          await change(j, at, [wire({ key: "A", days, time } as any)]);
          const title = `${old.every ?? old.days} 08:00, 8 July taken ${taken}, ${at} changed to ${days} ${time}`;
          const seen = await j.see(at.replace("11:40", "11:45"));
          const next = /(\d\d-\d\d) \d\d:\d\d/.exec(seen.list);
          const apart = next
            ? (Date.parse(`2026-${next[1]}T12:00:00Z`) -
                Date.parse("2026-07-08T12:00:00Z")) /
              864e5
            : 99;
          const keeps = !old.every && days === "WE";
          say(
            `${apart * 2 < 7 && apart >= 0 && !keeps ? `TOO SOON ${apart} DAYS` : apart === 99 ? "NO NEXT DOSE" : "ok"} | ${title} | list ${seen.list} | today ${seen.today}`,
          );
        }
}, 3_500_000);
