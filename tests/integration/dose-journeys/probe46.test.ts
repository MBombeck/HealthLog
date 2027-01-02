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
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("a missed dose and a change in the evening", async () => {
  const OUT = `${process.cwd()}/journeys-out/X46.txt`;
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
  for (const every of [2, 3, 7])
    for (const [to, at] of [
      ["", ""],
      ["08:00", "13:10"],
      ["08:00", "07:10"],
      ["11:00", "08:10"],
      ["11:00", "13:10"],
    ] as const)
      for (const way of [
        "row",
        "page",
        "pin",
        "bulk",
        "no name",
        "bulk no name",
      ]) {
        await truncateAllTables(prisma);
        const j = new Journey("Xm");
        const day = (n: number) =>
          new Date(Date.UTC(2026, 6, 8 - n * every)).toISOString().slice(0, 10);
        await j.start(`${day(3)} 00:00`, [
          { key: "A", every, time: "09:00" } as Plan,
        ]);
        for (const n of [3, 2])
          await j.take(`${day(n)} 09:03`, { named: `${day(n)} 09:00` });
        await j.take(`${day(1)} 09:30`, {
          named: `${day(1)} 09:00`,
          skip: true,
        });
        say(
          `## every ${every} 09:00, last one skipped, ${to ? `8 July ${at} changed to ${to}` : "no change"}, 13:15 taken by ${way}`,
        );
        if (to)
          await change(j, `2026-07-08 ${at}`, [
            wire({ key: "A", every, time: to } as any),
          ]);
        await see(j, "2026-07-08 13:14");
        const slot = `2026-07-08 ${to || "09:00"}`;
        vi.setSystemTime(j.t("2026-07-08 13:15"));
        if (way === "row") {
          const r0 = await prisma.medicationIntakeEvent.findMany({
            where: {
              medicationId: j.id,
              deletedAt: null,
              takenAt: null,
              skipped: false,
            },
          });
          const r = r0.find((x: any) => +x.scheduledFor === +j.t(slot));
          if (!r) {
            say(
              `   no row at ${slot}: ${r0.map((x: any) => j.f(x.scheduledFor)).join()}`,
            );
            continue;
          }
          const a: any = await callRoute(
            statusPOST as any,
            {
              method: "POST",
              route: "/api/medications/intake",
              auth: j.auth,
              body: { intakeId: r.id, status: "taken" },
            } as any,
          );
          say(`   row -> ${a.status}`);
        } else if (way === "bulk") await bulk(j, "2026-07-08 13:15", slot);
        else if (way === "bulk no name") await bulk(j, "2026-07-08 13:15");
        else
          say(
            `   ${way} -> ${await j.take("2026-07-08 13:15", way === "page" ? { named: slot } : way === "pin" ? { pin: slot } : {})}`,
          );
        await rows(j, "after");
        const gone = await prisma.medicationIntakeEvent.findFirst({
          where: {
            medicationId: j.id,
            deletedAt: null,
            scheduledFor: j.t(`${day(1)} 09:00`),
          },
        });
        say(
          `${gone?.skipped && !gone.takenAt ? "ok" : "ON THE SKIPPED DOSE"} | every ${every} ${to} ${at} ${way}`,
        );
        await see(j, "2026-07-08 13:20");
        await see(j, "2026-07-08 20:20");
      }
}, 3_500_000);
