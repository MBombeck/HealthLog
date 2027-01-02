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
it("an open dose goes before the skipped one", async () => {
  const OUT = `${process.cwd()}/journeys-out/X52.txt`;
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
  // The 20:00 dose of 8 July is skipped, the 23:00 one is open or near; then a take that names no dose.
  const P = (key: string, time: string | string[], more: object = {}) =>
    ({ key, time, ...more }) as Plan;
  const kinds: [string, Plan[], string][] = [
    ["one daily line 20:00 and 23:00", [P("A", ["20:00", "23:00"])], "fixed"],
    ["daily 20:00, daily 23:00", [P("A", "20:00"), P("B", "23:00")], "fixed"],
    [
      "every 7 20:00, daily 23:00",
      [P("A", "20:00", { every: 7 }), P("B", "23:00")],
      "fixed",
    ],
    [
      "WE 20:00, daily 23:00",
      [P("A", "20:00", { days: "WE" }), P("B", "23:00")],
      "fixed",
    ],
    [
      "daily 20:00, every 7 23:00",
      [P("A", "20:00"), P("B", "23:00", { every: 7 })],
      "counted",
    ],
    [
      "every 7 20:00, every 7 23:00",
      [P("A", "20:00", { every: 7 }), P("B", "23:00", { every: 7 })],
      "counted",
    ],
    [
      "every 2 20:00, every 7 23:00",
      [P("A", "20:00", { every: 2 }), P("B", "23:00", { every: 7 })],
      "counted",
    ],
    ["every 7 20:00 alone", [P("A", "20:00", { every: 7 })], "none"],
    ["every 2 20:00 alone", [P("A", "20:00", { every: 2 })], "none"],
    ["daily 20:00 alone", [P("A", "20:00")], "none"],
    [
      "every 7 20:00, as needed",
      [P("A", "20:00", { every: 7 }), P("B", "20:00", { prn: true })],
      "none",
    ],
  ];
  const at = (d: string) => `2026-07-${d}`;
  for (const [name, plans, other] of kinds)
    for (const changed of ["", "moved", "turned to MO"])
      for (const skipAt of ["08 20:05", "08 19:10"])
        for (const takeAt of [
          "08 21:05",
          "08 21:30",
          "08 22:10",
          "08 22:40",
          "08 23:05",
          "09 01:30",
          "09 03:30",
        ])
          for (const way of ["page", "bulk no name", "phone"]) {
            await truncateAllTables(prisma);
            const j = new Journey("Xk");
            await j.start("2026-07-01 00:00", plans);
            for (const p of plans)
              if (!p.prn)
                for (const t of [p.time].flat())
                  for (let d = 1; d <= 7; d += p.every ?? (p.days ? 7 : 1))
                    await j.take(`2026-07-0${d} ${t.replace(":00", ":03")}`, {
                      named: `2026-07-0${d} ${t}`,
                    });
            if (plans[0]!.every === 2)
              await prisma.medicationIntakeEvent.updateMany({
                where: {
                  medicationId: j.id,
                  scheduledFor: j.t("2026-07-07 20:00"),
                },
                data: {
                  scheduledFor: j.t("2026-07-06 20:00"),
                  takenAt: j.t("2026-07-06 20:03"),
                },
              });
            await j.take(at(skipAt), { skip: true, named: "2026-07-08 20:00" });
            if (changed) {
              // The other plan, or the only one, is changed after the skip.
              const next = plans.map((p, i) =>
                i !== plans.length - 1 || Array.isArray(p.time)
                  ? p
                  : changed === "moved"
                    ? {
                        ...p,
                        time: other === "none" ? "19:00" : "23:00",
                        ...(other !== "none" && { dose: "2" }),
                      }
                    : other === "none" && !p.prn
                      ? { key: p.key, time: p.time, days: "MO" }
                      : p,
              );
              if (JSON.stringify(next) === JSON.stringify(plans)) continue;
              await change(j, at("08 20:30"), next.map(wire));
            }
            const before = await j.see(at(takeAt));
            if (way === "page") await j.take(at(takeAt));
            else if (way === "phone") await bulk(j, at(takeAt), at(takeAt));
            else await bulk(j, at(takeAt));
            const all = (
              await prisma.medicationIntakeEvent.findMany({
                where: {
                  medicationId: j.id,
                  deletedAt: null,
                  scheduledFor: { gte: j.t("2026-07-08 12:00") },
                },
                orderBy: { scheduledFor: "asc" },
              })
            ).filter((r) => r.takenAt || r.skipped);
            const of = (t: string) =>
              all.find((r) => j.f(r.scheduledFor) === `07-08 ${t}`);
            const skipped = of("20:00");
            const open = of("23:00");
            const minutes =
              (Number(takeAt.slice(0, 2)) - 8) * 1440 +
              Number(takeAt.slice(3, 5)) * 60 +
              Number(takeAt.slice(6));
            const reach = other === "fixed" ? 120 : 60;
            const owes = other !== "none" && minutes >= 1380 - reach;
            const verdict = owes
              ? open?.takenAt
                ? skipped?.skipped && !skipped.takenAt
                  ? "ok"
                  : "BOTH ANSWERED"
                : skipped?.takenAt
                  ? "SKIPPED DOSE INSTEAD OF THE OPEN ONE"
                  : "OPEN DOSE LEFT, EXTRA"
              : open?.takenAt
                ? "FAR DOSE ANSWERED"
                : skipped?.takenAt
                  ? minutes - 1200 <= 360
                    ? "ok skip replaced"
                    : "LATE ON THE SKIPPED DOSE"
                  : "ok extra";
            const after = await j.see(at(takeAt));
            say(
              `${verdict} | ${name} | ${changed || "no change"} | skipped ${skipAt} | ${way} at ${takeAt} | rows ${all.map((r) => `${j.f(r.scheduledFor)} ${r.takenAt ? `taken ${j.f(r.takenAt).slice(6)}` : "skipped"}`).join(", ")} | before ${before.list.slice(4)} | list ${after.list.slice(4)} | today ${after.today}`,
            );
          }
}, 3_500_000);
