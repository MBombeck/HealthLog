import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { afterEach, beforeEach, it, vi } from "vitest";
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn().mockResolvedValue({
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
import { readTodayIntakes } from "@/lib/medications/intake-today";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("weekly, daily before, ticked twice two days apart", async () => {
  const OUT = `${process.cwd()}/journeys-out/X104-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const date = (d: number, t: string) =>
    `${new Date(Date.UTC(2026, 5, d)).toISOString().slice(0, 10)} ${t}`;
  for (const more of [1, 2, 3])
    for (const ago of [3])
      for (const was of ago ? [1, 2] : [7])
        for (const gap of [1, 2, 3])
          for (const how of ["row", "named", "pinned"])
            for (const order of ["later one first", "earlier one first"]) {
              const j = new Journey(`x104-${++n}`);
              const go: string[] = [];
              const first = 30;
              const due = first + 7;
              try {
                await j.start(date(1, "00:00"), [
                  { key: "A", time: "09:00", every: was },
                ]);
                if (ago) {
                  for (let d = 1; d <= first - ago; d += was)
                    await j.take(date(d, "09:00"), { named: date(d, "09:00") });
                  await j.med(date(first - ago, "12:00"), {
                    schedules: [wire({ key: "A", time: "09:00", every: 7 })],
                  });
                }
                let at = first;
                if (ago) {
                  let s: any = await j.see(date(first - ago, "12:05"));
                  let l = `2026-${s.list.slice(4).trim()}`;
                  at =
                    Math.round(
                      (Date.parse(l.slice(0, 10) + "T00:00:00Z") -
                        Date.UTC(2026, 5, 1)) /
                        864e5,
                    ) + 1;
                } else {
                  await j.take(date(first, "09:00"), {
                    named: date(first, "09:00"),
                  });
                  at = due;
                }
                for (let k = 0; k < more; k++, at += 7)
                  await j.take(date(at, "09:00"), { named: date(at, "09:00") });
                const slot = date(at, "09:00");
                await j.see(date(at, "09:01"));
                const row = await prisma.medicationIntakeEvent.findFirst({
                  where: {
                    medicationId: j.id,
                    scheduledFor: j.t(slot),
                    deletedAt: null,
                  },
                });
                const tick = async (
                  who: string,
                  taken: string,
                  when: string,
                ) => {
                  vi.setSystemTime(+j.t(when));
                  let r: any;
                  if (how === "row") {
                    if (!row) {
                      go.push("no row");
                      return;
                    }
                    r = await callRoute(
                      statusPOST as any,
                      {
                        method: "POST",
                        route: "/api/medications/intake",
                        auth: j.auth,
                        headers: { "idempotency-key": `x104-${n}-${who}` },
                        body: {
                          intakeId: row.id,
                          status: "taken",
                          takenAt: j.t(taken).toISOString(),
                        },
                      } as any,
                    );
                    go.push(
                      `${who} ${r.status}${r.data?.alreadyTaken ? " already" : ""}`,
                    );
                    return;
                  }
                  r = await callRoute(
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
                            scheduledFor: j.t(slot).toISOString(),
                            ...(how === "pinned" && {
                              forceSlotInstant: j.t(slot).toISOString(),
                            }),
                            takenAt: j.t(taken).toISOString(),
                            idempotencyKey: `x104-${n}-${who}`,
                          },
                        ],
                      },
                    } as any,
                  );
                  go.push(
                    `${who} ${r.status}:${JSON.stringify(r.data ?? r.error ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1]}`,
                  );
                };
                const early = date(at, "09:07"),
                  late = date(at + gap, "09:12");
                if (order === "later one first") {
                  await tick("B", late, late);
                  await tick("A", early, date(at + gap, "10:00"));
                } else {
                  await tick("A", early, early);
                  await tick("B", late, late);
                }
                const rows = (
                  await prisma.medicationIntakeEvent.findMany({
                    where: {
                      medicationId: j.id,
                      deletedAt: null,
                      takenAt: { gte: j.t(date(at, "00:00")) },
                    },
                    orderBy: [{ takenAt: "asc" }],
                  })
                ).map((x) => `${j.f(x.scheduledFor)}@${j.f(x.takenAt)}`);
                appendFileSync(
                  OUT,
                  `${rows.length === 1 ? "ok" : rows.length ? "STORED TWICE" : "TAKE LOST"} | ${rows.length} stored | every ${was} then ${more} weekly doses taken | gap ${gap} d | ${how} | ${order} | slot ${slot.slice(5)} | ${go.join(", ")} | ${rows.join(", ")}\n`,
                );
              } catch (e) {
                appendFileSync(
                  OUT,
                  `ERROR | every ${was} until ${ago} | gap ${gap} | ${how} | ${order} | ${String(e).slice(0, 200)}\n`,
                );
              }
            }
}, 2_400_000);
