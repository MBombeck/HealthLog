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
it("the open dose of the 2nd, days later", async () => {
  const OUT = `${process.cwd()}/journeys-out/X97-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const day = (d: number, t: string) =>
    `2026-07-${String(d).padStart(2, "0")} ${t}`;
  const plans: [string, number, boolean][] = [
    ["every 1", 1, true],
    ["fixed daily", 1, false],
    ["every 2", 2, true],
    ["every 3", 3, true],
    ["every 7", 7, true],
  ];
  const start = async (rolling: boolean, every: number) => {
    const j = new Journey(`x97-${++n}`);
    await j.start(day(1, "00:00"), [
      { key: "A", time: "09:00", ...(rolling && { every }) },
    ]);
    await j.take(day(1, "09:00"), { named: day(1, "09:00") });
    const due = 1 + every;
    await j.see(day(due, "09:04"));
    const row = await prisma.medicationIntakeEvent.findFirst({
      where: {
        medicationId: j.id,
        scheduledFor: j.t(day(due, "09:00")),
        deletedAt: null,
      },
    });
    return { j, due, rowId: row?.id };
  };
  const wait = async (j: Journey, due: number, later: number) => {
    for (let d = due + 1; d <= due + later; d++) {
      await j.nightly(day(d, "03:30"));
      await j.see(day(d, "08:00"));
    }
  };
  const named = (s: any) => {
    const l = `2026-${s.list.slice(4).trim()}`;
    return /\d\d:\d\d$/.test(l) ? l : "";
  };
  for (const [name, every, rolling] of plans)
    for (const later of [1, 2]) {
      const { j, due, rowId } = await start(rolling, every);
      await wait(j, due, later);
      const s: any = await j.see(day(due + later, "09:05"));
      const today = (await readTodayIntakes({ userId: j.userId, userTz: j.tz }))
        .map(
          (r: any) =>
            `${j.f(r.scheduledAt)}:${r.state ?? r.status}${r.id === rowId ? " SAME ROW" : ""}`,
        )
        .join(", ");
      const kept = rowId
        ? await prisma.medicationIntakeEvent.findUnique({
            where: { id: rowId },
          })
        : null;
      appendFileSync(
        OUT,
        `ok | offer | ${name} | ${later} d later | today: ${today || "-"} | list ${s.list.slice(4)} | card ${s.card} | reminders ${s.sent ?? s.remind ?? JSON.stringify(s).slice(0, 400)} | row of the due day ${!rowId ? "never made" : !kept || kept.deletedAt ? "gone" : kept.autoMissed ? "missed" : "open"}\n`,
      );
    }
  for (const [name, every, rolling] of plans)
    for (const later of [1, 2])
      for (const clock of ["09:00", "09:05"])
        for (const how of ["row", "named", "pinned"])
          for (const order of [
            "old time last",
            "old time first",
            "old time first, other from the same picture",
          ]) {
            const { j, due, rowId } = await start(rolling, every);
            await wait(j, due, later);
            const go: string[] = [];
            const at = day(due + later, "09:05");
            const planned = j.t(day(due, "09:00")),
              moment = j.t(day(due, clock));
            let seen: string | null = null;
            const other = async () => {
              const s: any = await j.see(at);
              const l = seen ?? named(s);
              const use = l && l <= at ? l : "";
              await j.take(at, use ? { named: use } : {});
              go.push(`list ${use ? "names " + use.slice(5) : "names none"}`);
            };
            const phone = async (how2 = how): Promise<void> => {
              vi.setSystemTime(+j.t(day(due + later, "09:20")));
              if (how2 === "row") {
                if (!rowId) {
                  go.push("no row");
                  return;
                }
                const r: any = await callRoute(
                  statusPOST as any,
                  {
                    method: "POST",
                    route: "/api/medications/intake",
                    auth: j.auth,
                    headers: { "idempotency-key": `x97r-${n}` },
                    body: {
                      intakeId: rowId,
                      status: "taken",
                      takenAt: moment.toISOString(),
                    },
                  } as any,
                );
                go.push(
                  `phone ${r.status}${r.data?.alreadyTaken ? " already" : ""}${r.status >= 300 ? " " + JSON.stringify(r.error).slice(0, 80) : ""}`,
                );
                return;
              }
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
                        skipped: false,
                        scheduledFor: planned.toISOString(),
                        ...(how2 === "pinned" && {
                          forceSlotInstant: planned.toISOString(),
                        }),
                        takenAt: moment.toISOString(),
                        idempotencyKey: `x97-${n}`,
                      },
                    ],
                  },
                } as any,
              );
              go.push(
                `phone ${r.status}:${JSON.stringify(r.data ?? r.error ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1]}`,
              );
              if (
                how2 === "pinned" &&
                JSON.stringify(r.data ?? "").includes("force_slot")
              )
                await phone("named");
            };
            try {
              if (order === "old time last") {
                await other();
                await phone();
              } else {
                if (order.endsWith("picture")) seen = named(await j.see(at));
                await phone();
                await other();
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
                .map((x) => `${j.f(x.scheduledFor)}@${j.f(x.takenAt)}`)
                .filter((x) => !x.startsWith("07-01"));
              appendFileSync(
                OUT,
                `${order !== "old time last" || rows.length === (rolling && clock === "09:00" ? 1 : 2) ? "ok" : rows.length > 1 ? "STORED TWICE" : "TAKE LOST"} | ${rows.length} stored | ${name} | ${later} d later | ${clock} ${how} | ${order} | ${go.join(", ")} | ${rows.join(", ")}\n`,
              );
            } catch (e) {
              appendFileSync(
                OUT,
                `ERROR | ${name} | ${later} d later | ${clock} ${how} | ${order} | ${String(e).slice(0, 200)}\n`,
              );
            }
          }
}, 2_400_000);
