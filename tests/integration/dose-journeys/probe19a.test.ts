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
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** A dose ticked 1 to 7 hours before its time, by every way a client has: on its slot, once, and not asked for again. Beyond six hours an extra dose is right. */
it("early tick", async () => {
  const OUT = `${process.cwd()}/journeys-out/E19a.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const sets: [string, Plan[], string][] = [
    ["08+14", [{ key: "A", time: ["08:00", "14:00"] }], "14:00"],
    ["08+20", [{ key: "A", time: ["08:00", "20:00"] }], "20:00"],
    ["14", [{ key: "A", time: "14:00" }], "14:00"],
    ["Wednesdays 14", [{ key: "A", time: "14:00", days: "WE" }], "14:00"],
    ["08, 11, 14", [{ key: "A", time: ["08:00", "11:00", "14:00"] }], "14:00"],
    ["every 7 at 14", [{ key: "A", time: "14:00", every: 7 }], "14:00"],
    [
      "every 7 at 09, daily 14",
      [
        { key: "A", time: "09:00", every: 7 },
        { key: "B", time: "14:00" },
      ],
      "14:00",
    ],
    [
      "every 7 at 14, daily 08",
      [
        { key: "A", time: "14:00", every: 7 },
        { key: "B", time: "08:00" },
      ],
      "14:00",
    ],
    [
      "Wednesdays 08, daily 20",
      [
        { key: "A", time: "08:00", days: "WE" },
        { key: "B", time: "20:00" },
      ],
      "20:00",
    ],
  ];
  const D = "2026-07-08";
  for (const [name, plans, clock] of sets.slice(0, 3))
    for (const first of ["others taken", "others open"])
      for (const early of [0.1, 1, 2, 3, 5.9, 7])
        for (const way of [
          "page",
          "page, no time",
          "pin",
          "bulk",
          "phone",
          "row",
          "row, no time",
          "row then phone 40 s later",
          "phone then row 40 s later",
          "row twice 40 s apart",
        ]) {
          await truncateAllTables(prisma);
          const j = new Journey("P19");
          const due = +j.t(`${D} ${clock}`);
          const at = due - Math.round(early * 60) * 60_000 + 11_000;
          const others = plans
            .flatMap((p) => [p.time].flat())
            .filter((t) => t !== clock);
          await j.start("2026-07-01 00:00", plans);
          await prisma.session.updateMany({
            data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
          });
          for (const p of plans)
            for (const t of [p.time].flat())
              await j.take(`2026-07-01 ${t}`, { named: `2026-07-01 ${t}` });
          for (const k of [6, 7])
            for (const p of plans)
              if (!p.every && !p.days)
                for (const t of [p.time].flat())
                  await j.take(`2026-07-0${k} ${t}`, {
                    named: `2026-07-0${k} ${t}`,
                  });
          await j.see(`${D} 05:30`);
          if (first === "others taken")
            for (const t of others)
              if (+j.t(`${D} ${t}`) < at)
                await j.take(`${D} ${t}`, { named: `${D} ${t}` });
          vi.setSystemTime(at);
          const clockNow = new Date(at)
            .toLocaleString("sv-SE", { timeZone: j.tz })
            .slice(0, 16);
          const before = await j.see(clockNow);
          const s = new Date(due).toISOString();
          const count = () =>
            prisma.medicationIntakeEvent.count({
              where: {
                medicationId: j.id,
                takenAt: { not: null },
                deletedAt: null,
              },
            });
          const n0 = await count();
          const row = (
            await prisma.medicationIntakeEvent.findFirst({
              where: {
                medicationId: j.id,
                scheduledFor: new Date(due),
                deletedAt: null,
              },
            })
          )?.id;
          const send = async (w: string, t: number): Promise<string> => {
            vi.setSystemTime(t);
            const iso = new Date(t).toISOString();
            const key = `e19-key-${++n}`;
            if (w.startsWith("row")) {
              if (!row) return "no row";
              const r: any = await callRoute(
                statusPOST as any,
                {
                  method: "POST",
                  route: "/api/medications/intake",
                  auth: j.auth,
                  body: {
                    intakeId: row,
                    status: "taken",
                    ...(w === "row" && { takenAt: iso }),
                  },
                } as any,
              );
              return `${r.status}${r.error ? ` ${r.error}` : ""}`;
            }
            if (w === "bulk" || w === "phone") {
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
                        idempotencyKey: key,
                        scheduledFor: s,
                        ...(w === "phone" && { forceSlotInstant: s }),
                        takenAt: iso,
                      },
                    ],
                  },
                } as any,
              );
              return `${r.status} ${r.data?.entries?.[0]?.status} ${r.data?.entries?.[0]?.reason ?? ""}`;
            }
            const r: any = await callRoute(
              intakePOST as any,
              {
                method: "POST",
                route: "/api/medications/{id}/intake",
                params: { id: j.id },
                auth: j.auth,
                headers: { "idempotency-key": key },
                body: {
                  skipped: false,
                  ...(w === "pin"
                    ? { forceSlotInstant: s, takenAt: iso }
                    : {
                        scheduledFor: s,
                        ...(w === "page" && { takenAt: iso }),
                      }),
                },
              } as any,
            );
            return `${r.status}${r.data?.alreadyTaken ? " already" : ""}${r.error ? ` ${r.error}` : ""}`;
          };
          const pair =
            way === "row then phone 40 s later"
              ? ["row", "phone"]
              : way === "phone then row 40 s later"
                ? ["phone", "row"]
                : way === "row twice 40 s apart"
                  ? ["row", "row"]
                  : [way];
          const said: string[] = [];
          for (const [k, w] of pair.entries())
            said.push(await send(w, at + k * 40_000));
          if (said[0] === "no row") {
            appendFileSync(
              OUT,
              `no row | ${name} | ${first} | ${early} h early | ${way} | before today ${before.today}
`,
            );
            continue;
          }
          const got = (await count()) - n0;
          const rows = (
            await prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                takenAt: { gte: new Date(at - 1000) },
                deletedAt: null,
              },
            })
          ).map((r) => j.f(r.scheduledFor));
          const after = await j.see(clockNow);
          vi.mocked(dispatchNotification).mockClear();
          for (const m of [5, 35, 65, 125]) {
            vi.setSystemTime(due + m * 60_000);
            await (handleReminderCheck as any)([]);
          }
          const told = [
            ...new Set(
              vi
                .mocked(dispatchNotification)
                .mock.calls.map(([p]: any) => j.f(p.metadata.scheduledAt)),
            ),
          ];
          const me = `${D.slice(5)} ${clock}`;
          const asked = after.today
            .split(" ")
            .filter((x) => x.startsWith(clock) && !/taken/.test(x));
          const bad: string[] = [];
          if (got !== 1) bad.push(got ? `${got} DOSES` : "NOT STORED");
          if (early < 6.01) {
            if (got && !rows.includes(me)) bad.push("OFF ITS SLOT");
            if (told.includes(me)) bad.push("REMINDED AGAIN");
            if (asked.length) bad.push("ASKED AGAIN");
            if (after.list.slice(4) === me) bad.push("LIST ASKS AGAIN");
          } else if (
            rows.includes(me)
              ? told.includes(me)
              : !told.includes(me) && !plans.some((p) => p.every)
          )
            bad.push("SILENT OR ASKED WRONGLY");
          const open =
            first === "others open"
              ? others.filter(
                  (t) =>
                    +j.t(`${D} ${t}`) < at &&
                    before.today.includes(`${t}:`) &&
                    !after.today.includes(`${t}:`),
                )
              : [];
          if (open.length) bad.push(`GONE ${open.join()}`);
          appendFileSync(
            OUT,
            `${bad.join("+") || "ok"} | ${name} | ${first} | ${early} h early | ${way} | ${said.join(" / ")} | stored on ${rows.join()} | told ${told.join()} | today ${before.today} => ${after.today} | list ${after.list}
`,
          );
        }
}, 3_500_000);
