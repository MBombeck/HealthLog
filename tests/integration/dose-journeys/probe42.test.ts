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
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("two journeys with their rows", async () => {
  const OUT = `${process.cwd()}/journeys-out/V42r.txt`;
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
  for (const unnamed of [true, false])
    for (const beside of [true, false]) {
      await truncateAllTables(prisma);
      const j = new Journey("V42");
      await j.start("2026-07-07 00:00", [
        { key: "A", time: "00:45", every: 1 } as Plan,
        ...(beside ? [{ key: "B", time: "01:15" } as Plan] : []),
      ]);
      say(
        `## 00:45 every 1 day${beside ? " beside 01:15" : ""}, 07-08 taken at 21:30, page ${unnamed ? "without a name" : "by name"} 22:32, batch by name 23:47`,
      );
      await j.take("2026-07-07 00:48", { named: "2026-07-07 00:45" });
      if (beside) {
        await j.take("2026-07-07 01:18", { named: "2026-07-07 01:15" });
        await j.take("2026-07-08 01:18", { named: "2026-07-08 01:15" });
      }
      await j.take("2026-07-08 21:30", { named: "2026-07-08 00:45" });
      await see(j, "2026-07-08 21:32");
      const r: any = await j.take(
        "2026-07-08 22:32",
        unnamed ? {} : { named: "2026-07-09 00:45" },
      );
      say(`   22:32 page -> ${JSON.stringify(r ?? "").slice(0, 200)}`);
      await see(j, "2026-07-08 22:34");
      await bulk(j, "2026-07-08 23:47", "2026-07-09 00:45");
      await rows(j, "after");
      await see(j, "2026-07-08 23:49");
      await see(j, "2026-07-09 00:17");
      await see(j, "2026-07-09 00:50");
      await see(j, "2026-07-09 02:00");
      await see(j, "2026-07-10 00:50");
    }
  for (const base of ["2026-03-29", "2026-07-12", "2026-07-13"])
    for (const times of [
      ["18:00"],
      ["12:00", "18:00"],
      ["06:00", "12:00", "18:00", "23:00"],
    ]) {
      await truncateAllTables(prisma);
      const j = new Journey("V42");
      const before = `${base.slice(0, 8)}${String(+base.slice(8) - 1).padStart(2, "0")}`;
      await j.start(
        `${before} 00:00`,
        times.map((time, i) => ({ key: "ABCD"[i], time }) as Plan),
      );
      say(
        `## daily ${times} taken 20:14 on ${base} 18:00, 20:29 changed to MO,WE,FR 06:00`,
      );
      await bulk(j, `${base} 20:14`, `${base} 18:00`);
      await see(j, `${base} 20:16`);
      await change(j, `${base} 20:29`, [
        wire({ key: "A", time: "06:00", days: "MO,WE,FR" }),
      ]);
      await rows(j, "after");
      await see(j, `${base} 20:31`);
      const next = `${base.slice(0, 8)}${String(+base.slice(8) + 1).padStart(2, "0")}`;
      await see(j, `${next} 05:50`);
      await see(j, `${next} 06:10`);
      await see(j, `${next} 09:00`);
    }
}, 3_500_000);
