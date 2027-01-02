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
import { processMedicationIntakeImportJob } from "@/lib/jobs/medication-intake-import";
import { buildMedicationImportEntries } from "@/lib/medications/intake-import-payload";
import { intakeImportOrigin } from "@/lib/medications/intake-import-write";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** A late dose, the plan changed to another kind, then doses brought in from elsewhere: the late dose stays taken and is asked for nowhere. */
it("brought in after the change", async () => {
  const OUT = `${process.cwd()}/journeys-out/I27.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const A = (time: string, more: object = {}) =>
    ({ key: "A", time, ...more }) as Plan;
  let n = 0;
  const befores: [string, Plan, string, string][] = [
    ["daily 20", A("20:00"), "20:00", "22:25"],
    ["daily 08", A("08:00"), "08:00", "11:30"],
    ["WE 20", A("20:00", { days: "WE" }), "20:00", "22:25"],
    ["every 2 20", A("20:00", { every: 2 }), "20:00", "22:25"],
  ];
  const afters: [string, Plan][] = [
    ["every 3 08", A("08:00", { every: 3 })],
    ["every 7 20", A("20:00", { every: 7 })],
    ["daily 08", A("08:00")],
    ["daily 21", A("21:00")],
    ["SA 20", A("20:00", { days: "SA" })],
  ];
  const ways = [
    "pasted list, now",
    "pasted list, now and the late dose and yesterday",
    "history file, now",
    "history file with the late dose by its slot",
    "phone, unnamed",
    "phone, old doses of the week",
    "phone list with its own keys",
  ];
  for (const [b, before, clock, late] of befores)
    for (const [a, after] of afters)
      for (const way of ways)
        for (const when of ["2026-07-08 23:42", "2026-07-09 12:00"]) {
          if (a === b) continue;
          await truncateAllTables(prisma);
          const j = new Journey("P27");
          const gap = before.every ?? (before.days ? 7 : 1);
          const start = 8 - gap * Math.floor(7 / gap);
          await j.start(`2026-07-0${start} 00:00`, [before]);
          await prisma.session.updateMany({
            data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
          });
          for (let d = start; d < 8; d += gap)
            await j.take(`2026-07-0${d} ${clock}`, {
              named: `2026-07-0${d} ${clock}`,
            });
          await j.see(`2026-07-08 ${late}`);
          await j.take(`2026-07-08 ${late}`, { named: `2026-07-08 ${clock}` });
          await j.med(
            "2026-07-08 23:10",
            { schedules: [wire(after)] },
            "change",
          );
          const one = await j.see("2026-07-08 23:11");
          j.at(when);
          const local = (s: string) => ({
            datum: s.slice(0, 10),
            uhrzeit: `${s.slice(11)}:00`,
          });
          let said = "";
          const job = async (payload: any) => {
            const total = payload.entries.length;
            const row = await prisma.medicationIntakeImportJob.create({
              data: {
                recordUserId: j.userId,
                actorUserId: j.userId,
                medicationId: j.id,
                payload,
                progress: {
                  processed: 0,
                  total,
                  imported: 0,
                  skippedByReason: {},
                  skipDetails: [],
                  skippedDetailsOmitted: 0,
                  touchedDays: [],
                  rollupProcessed: 0,
                },
              } as any,
            });
            const done: any = await processMedicationIntakeImportJob(row.id);
            said = `${done?.imported} of ${total} ${JSON.stringify(done?.skipReasons ?? "")}`;
          };
          const bulk = async (entries: any[]) => {
            const r: any = await callRoute(
              bulkPOST as any,
              {
                method: "POST",
                route: "/api/medications/intake/bulk",
                auth: j.auth,
                body: {
                  entries: entries.map((e) => ({
                    medicationId: j.id,
                    skipped: false,
                    idempotencyKey: `i27-${++n}-${e.takenAt}`,
                    ...e,
                  })),
                },
              } as any,
            );
            said = `${r.status} ${JSON.stringify(r.data?.entries?.map((e: any) => e.status) ?? r.error).slice(0, 120)}`;
          };
          const iso = (s: string) => j.t(s).toISOString();
          const lateAt = `2026-07-08 ${late}`;
          if (way.startsWith("pasted"))
            await job(
              JSON.parse(
                JSON.stringify({
                  entries: buildMedicationImportEntries(
                    j.id,
                    (way.endsWith("now")
                      ? [when]
                      : ["2026-07-07 21:15", lateAt, when]
                    ).map(local),
                    j.tz,
                  ),
                  origin: intakeImportOrigin("cookie" as any),
                }),
              ),
            );
          if (way.startsWith("history"))
            await job({
              entries: (way.endsWith("now")
                ? [[when, when]]
                : [
                    [`2026-07-08 ${clock}`, lateAt],
                    [when, when],
                  ]
              ).map(([s, t], i) => ({
                medicationId: j.id,
                scheduledFor: iso(s!),
                takenAt: iso(t!),
                idempotencyKey: `i27-h-${n++}`,
                sourceLine: i + 1,
              })),
            });
          if (way === "phone, unnamed") await bulk([{ takenAt: iso(when) }]);
          if (way === "phone, old doses of the week")
            await bulk(
              ["2026-07-05 21:15", "2026-07-06 21:15", when].map((t) => ({
                takenAt: iso(t),
              })),
            );
          if (way.endsWith("own keys"))
            await bulk(
              [lateAt, when].map((t) => ({
                takenAt: iso(t),
                scheduledFor: iso(t),
              })),
            );
          const two = await j.see(
            when.replace("23:42", "23:43").replace("12:00", "12:01"),
          );
          const three = await j.see("2026-07-09 21:30");
          const dose = `07-08 ${clock}`;
          const bad: string[] = [];
          for (const [k, s] of [
            ["AT ONCE", two],
            ["NEXT EVENING", three],
          ] as [string, any][]) {
            if (s.list.endsWith(dose) || s.card.startsWith(dose))
              bad.push(`${k} ASKS AGAIN`);
            if (s.sent.includes(`@${dose}`)) bad.push(`${k} REMINDED`);
            if (s.missed.includes(dose)) bad.push(`${k} MISSED`);
          }
          if (k2(two.today, clock, when)) bad.push("TODAY OFFERS IT");
          const took = (s: any) => +s.adh.split("/")[0];
          if (took(two) < took(one))
            bad.push(`FEWER TAKEN ${one.adh} to ${two.adh}`);
          appendFileSync(
            OUT,
            `${bad.join("+") || "ok"} | ${b} to ${a} | ${way} ${when.slice(5)} | ${said} | list ${one.list} => ${two.list} => ${three.list} | card ${two.card} | today ${one.today} => ${two.today} | missed [${one.missed}] => [${two.missed}] => [${three.missed}] | extra [${two.extra}] | counts ${one.adh} => ${two.adh} => ${three.adh} | sent ${two.sent} / ${three.sent}\n`,
          );
        }
}, 3_500_000);
function k2(today: string, clock: string, when: string) {
  return (
    when.startsWith("2026-07-08") &&
    new RegExp(`(^| )${clock}:(?!taken)`).test(today)
  );
}
