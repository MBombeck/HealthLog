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
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** The next dose of a plan counted from the last one, taken near its time: it is stored, and the answer never names the dose before. */
it("the next dose is not the one before", async () => {
  const OUT = `${process.cwd()}/journeys-out/L41.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  for (const every of [1, 2, 3, 5, 7])
    for (const late of [0, 100])
      for (const beside of [false, true])
        for (const min of [-120, -55, -40, -20, -5, 0, 3, 20, 90])
          for (const way of [
            "page",
            "page, no name",
            "page pin",
            "bulk",
            "bulk, no name",
            "bulk pin",
            "row",
          ] as const) {
            if (
              beside &&
              (late || ![3, 7].includes(every) || ![-40, 3, 20].includes(min))
            )
              continue;
            await truncateAllTables(prisma);
            const j = new Journey("P41");
            await j.start("2026-06-30 00:00", [
              { key: "A", time: "14:00", every } as Plan,
              ...(beside ? [{ key: "B", time: "21:00" } as Plan] : []),
            ]);
            const slot = +j.t("2026-07-08 14:00");
            const S = new Date(slot).toISOString();
            const last = new Date(slot - every * 864e5);
            vi.setSystemTime(new Date(+last + late * 6e4));
            const post = async (b: any) => {
              const r: any = await callRoute(
                intakePOST as any,
                {
                  method: "POST",
                  route: "/api/medications/{id}/intake",
                  params: { id: j.id },
                  auth: j.auth,
                  body: { skipped: false, ...b },
                } as any,
              );
              return {
                said: `${r.status}${r.data?.alreadyTaken ? " already" : ""}`,
                id: r.data?.id,
                ok: r.status < 300 && !r.data?.alreadyTaken,
              };
            };
            const first = await post({
              scheduledFor: last.toISOString(),
              takenAt: new Date().toISOString(),
            });
            const now = slot + min * 6e4;
            const s0 = await j.see(
              new Date(now)
                .toLocaleString("sv-SE", { timeZone: j.tz })
                .slice(0, 16),
            );
            vi.setSystemTime(new Date(now));
            const T = new Date(now).toISOString();
            const count = () =>
              prisma.medicationIntakeEvent.count({
                where: {
                  medicationId: j.id,
                  deletedAt: null,
                  takenAt: { not: null },
                },
              });
            const c0 = await count();
            const bulk = async (e: any) => {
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
                        idempotencyKey: `l41-${++n}`,
                        skipped: false,
                        takenAt: T,
                        ...e,
                      },
                    ],
                  },
                } as any,
              );
              const x = r.data?.entries?.[0];
              return {
                said: `${x?.status ?? r.status}${x?.reason ? ` ${x.reason}` : ""}`,
                id: x?.intake?.id ?? x?.id,
                ok: ["inserted", "updated"].includes(x?.status),
              };
            };
            let a: { said: string; id?: string; ok: boolean };
            if (way === "row") {
              const row = await prisma.medicationIntakeEvent.findFirst({
                where: {
                  medicationId: j.id,
                  scheduledFor: new Date(slot),
                  takenAt: null,
                  deletedAt: null,
                },
              });
              if (!row) continue;
              const r: any = await callRoute(
                statusPOST as any,
                {
                  method: "POST",
                  route: "/api/medications/intake",
                  auth: j.auth,
                  body: { intakeId: row.id, status: "taken", takenAt: T },
                } as any,
              );
              a = {
                said: `${r.status}`,
                id: r.data?.id ?? row.id,
                ok: r.status < 300,
              };
            } else
              a =
                way === "page"
                  ? await post({ scheduledFor: S, takenAt: T })
                  : way === "page, no name"
                    ? await post({ takenAt: T })
                    : way === "page pin"
                      ? await post({
                          scheduledFor: S,
                          forceSlotInstant: S,
                          takenAt: T,
                        })
                      : way === "bulk"
                        ? await bulk({ scheduledFor: S })
                        : way === "bulk, no name"
                          ? await bulk({})
                          : await bulk({
                              scheduledFor: S,
                              forceSlotInstant: S,
                            });
            const c1 = await count();
            const s = await j.see(
              new Date(now + 2 * 6e4)
                .toLocaleString("sv-SE", { timeZone: j.tz })
                .slice(0, 16),
            );
            const bad: string[] = [];
            if (c1 !== c0 + 1) bad.push(`DOSE LOST, ${c1 - c0} STORED`);
            if (a.id && a.id === first.id)
              bad.push("ANSWER NAMES THE DOSE BEFORE");
            if (!a.ok) bad.push("NOT ACCEPTED");
            if (
              s.list.endsWith("07-08 14:00") ||
              /14:00:(due|overdue|pending|upcoming)/.test(s.today)
            )
              bad.push("ASKED AGAIN");
            if (s.extra) bad.push("EXTRA");
            appendFileSync(
              OUT,
              `${bad.join("+") || "ok"} | every ${every}${beside ? " beside 21:00" : ""} | last taken ${late} min late | ${min} min from the time | ${way} ${a.said} | list ${s0.list.slice(4)} => ${s.list.slice(4)} | today ${s0.today} => ${s.today} | counts ${s0.adh} => ${s.adh}\n`,
            );
          }
}, 3_500_000);
