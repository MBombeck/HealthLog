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
  const OUT = `${process.cwd()}/journeys-out/X43.txt`;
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
  for (const [to, when] of [
    ["07:00", "19:30"],
    ["09:00", "19:30"],
    ["07:00", "11:40"],
    ["18:00", "19:30"],
    ["07:00", "22:00"],
  ] as const)
    for (const enter of ["nothing", "old slot", "new slot", "no name"]) {
      await truncateAllTables(prisma);
      const j = new Journey("Xj");
      await j.start("2026-07-01 00:00", [{ key: "A", time: "08:00" } as Plan]);
      for (let d = 1; d < 8; d++)
        await j.take(`2026-07-0${d} 08:03`, { named: `2026-07-0${d} 08:00` });
      say(
        `## daily 08:00, 8 July taken by nobody, ${when} changed to daily ${to}, next morning entered: ${enter}`,
      );
      await see(j, "2026-07-08 19:20");
      await change(j, `2026-07-08 ${when}`, [wire({ key: "A", time: to })]);
      const hist = async (t: string) => {
        vi.setSystemTime(j.t(t));
        const r: any = await callRoute(
          historyGET as any,
          {
            method: "GET",
            route: "/api/medications/{id}/dose-history",
            params: { id: j.id },
            auth: j.auth,
            query: {
              from: j.t("2026-07-08 00:00").toISOString(),
              to: j.t("2026-07-09 00:00").toISOString(),
            },
          } as any,
        );
        say(
          `   ${t} history of 8 July: ${(r.data?.rows ?? []).map((x: any) => `${j.f(x.at)} ${x.kind} ${x.state ?? x.status}`).join(", ") || "nothing"}`,
        );
      };
      await see(j, `2026-07-08 ${when === "22:00" ? "22:02" : "19:45"}`);
      await hist("2026-07-08 23:30");
      await hist("2026-07-09 06:30");
      if (enter !== "nothing") {
        const r = await j.take("2026-07-09 09:10", {
          taken: "2026-07-08 21:45",
          ...(enter !== "no name" && {
            named: `2026-07-08 ${enter === "old slot" ? "08:00" : to}`,
          }),
        } as any);
        say(`   09:10 entered -> ${r}`);
      }
      await hist("2026-07-09 09:12");
      await rows(j, "after");
      await see(j, "2026-07-09 09:12");
    }
}, 3_500_000);
