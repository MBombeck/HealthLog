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
import { PUT as intakePUT } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** A row put back as it was by an undo that names its time and its slot: the dose is what it was, on Today and in compliance. */
it("put back", async () => {
  const OUT = `${process.cwd()}/journeys-out/U24.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const D = "2026-07-08";
  let n = 0;
  const sets: [string, Plan[], Plan[]?][] = [
    ["08", [{ key: "A", time: "08:00" }]],
    ["08+13", [{ key: "A", time: ["08:00", "13:00"] }]],
    ["WE 08", [{ key: "A", time: "08:00", days: "WE" }]],
    ["every 7 at 08", [{ key: "A", time: "08:00", every: 7 }]],
    [
      "08, every 7 at 13",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "13:00", every: 7 },
      ],
    ],
    [
      "every 7 at 08, 13",
      [
        { key: "A", time: "08:00", every: 7 },
        { key: "B", time: "13:00" },
      ],
    ],
    [
      "07+13 to 08+13",
      [{ key: "A", time: ["07:00", "13:00"] }],
      [{ key: "A", time: ["08:00", "13:00"] }],
    ],
    ["07 to 08", [{ key: "A", time: "07:00" }], [{ key: "A", time: "08:00" }]],
  ];
  const doings = [
    "skipped, put back",
    "time corrected to 09:30, put back",
    "time corrected to 13:20, put back",
    "own slot named with the time",
    "own slot named alone",
    "extra at the minute, slot named alone",
  ];
  for (const [name, plans, after] of sets)
    for (const change of after
      ? ["before the edit", "between edit and undo"]
      : ["none"])
      for (const tookAt of ["07:10", "08:00", "08:02", "11:30", "13:01"])
        for (const noon of ["open", "taken"])
          for (const doing of doings) {
            const old = [plans[0]!.time].flat()[0]!;
            const other =
              plans.length > 1
                ? (plans[1]!.time as string)
                : ([plans[0]!.time].flat()[1] ?? null);
            if (noon === "taken" && !other) continue;
            if (
              doing.startsWith("extra") &&
              (tookAt !== "08:00" ||
                after ||
                (plans.length === 1 && plans[0]!.every))
            )
              continue;
            if (
              change === "between edit and undo" &&
              !doing.includes("put back")
            )
              continue;
            if (after && tookAt < "08:00" && tookAt < old) continue;
            await truncateAllTables(prisma);
            const j = new Journey("P24");
            await j.start("2026-07-01 00:00", plans);
            await prisma.session.updateMany({
              data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
            });
            for (const p of plans)
              for (const t of [p.time].flat())
                for (const k of p.every || p.days ? [1] : [1, 2, 3, 4, 5, 6, 7])
                  await j.take(`2026-07-0${k} ${t}`, {
                    named: `2026-07-0${k} ${t}`,
                  });
            await j.see(`${D} 06:30`);
            const call = (body: any) =>
              callRoute(
                intakePOST as any,
                {
                  method: "POST",
                  route: "/api/medications/{id}/intake",
                  params: { id: j.id },
                  auth: j.auth,
                  headers: { "idempotency-key": `u24-key-${++n}` },
                  body: { skipped: false, ...body },
                } as any,
              ) as any;
            const t = +j.t(`${D} ${tookAt}`),
              iso = (x: number) => new Date(x).toISOString(),
              slotOld = j.t(`${D} ${old}`).toISOString();
            vi.setSystemTime(t + 1000);
            const first = await call(
              doing.startsWith("extra")
                ? { takenAt: iso(t), extraDose: true }
                : {
                    takenAt: iso(t),
                    scheduledFor: slotOld,
                    forceSlotInstant: slotOld,
                  },
            );
            let id = first.data?.id;
            if (noon === "taken") {
              vi.setSystemTime(+j.t(`${D} 13:02`));
              await call({
                takenAt: iso(+j.t(`${D} 13:02`)),
                scheduledFor: j.t(`${D} ${other}`).toISOString(),
              });
            }
            const med = () =>
              j.med(`${D} 13:30`, { schedules: after!.map(wire) }, "change");
            if (change === "before the edit") await med();
            const get = () =>
              prisma.medicationIntakeEvent.findUnique({ where: { id } });
            const before = await get();
            const look = await j.see(`${D} 13:31`);
            if (!before) {
              appendFileSync(
                OUT,
                `SETUP | ${name} | ${tookAt} | ${noon} | ${doing} | ${first.status} ${first.error}\n`,
              );
              continue;
            }
            const put = async (at: string, body: any) => {
              vi.setSystemTime(+j.t(`${D} ${at}`));
              const answer: any = await callRoute(
                intakePUT as any,
                {
                  method: "PUT",
                  route: "/api/medications/{id}/intake/{eventId}",
                  params: { id: j.id, eventId: id },
                  auth: j.auth,
                  body,
                } as any,
              );
              id = answer.data?.id ?? id;
              return answer;
            };
            const said: string[] = [];
            const was = {
              takenAt: before.takenAt!.toISOString(),
              scheduledFor: before.scheduledFor.toISOString(),
            };
            if (doing === "skipped, put back")
              said.push(`${(await put("13:40", { skipped: true })).status}`);
            if (doing.startsWith("time corrected"))
              said.push(
                `${(await put("13:40", { takenAt: j.t(`${D} ${doing.slice(18, 23)}`).toISOString() })).status}`,
              );
            if (change === "between edit and undo")
              await j.med(
                `${D} 13:41`,
                { schedules: after!.map(wire) },
                "change",
              );
            const mid = await get();
            const r = await put(
              "13:42",
              doing.includes("put back")
                ? { ...was, status: "taken", skipped: false }
                : doing === "own slot named with the time"
                  ? was
                  : {
                      scheduledFor:
                        slotOld === was.scheduledFor ||
                        doing.startsWith("extra")
                          ? j.t(`${D} 08:00`).toISOString()
                          : was.scheduledFor,
                    },
            );
            said.push(`${r.status} ${r.error ?? ""}`);
            const end = await get();
            const see = await j.see(`${D} 13:43`);
            vi.mocked(dispatchNotification).mockClear();
            for (const h of ["14:10", "16:10", "20:10"]) {
              j.at(`${D} ${h}`);
              await (handleReminderCheck as any)([]);
            }
            const told = [
              ...new Set(
                vi
                  .mocked(dispatchNotification)
                  .mock.calls.map(([p]: any) =>
                    j.f(p.metadata.scheduledAt).slice(6),
                  ),
              ),
            ];
            const bad: string[] = [];
            const moved = change === "between edit and undo";
            const becomes = doing.startsWith("extra");
            const goal =
              becomes || moved ? "08:00" : j.f(before.scheduledFor).slice(6);
            if (r.status !== 200) bad.push("REFUSED");
            if (!end || end.deletedAt || !end.takenAt || end.skipped)
              bad.push("NOT TAKEN");
            else {
              if (+end.takenAt !== +before.takenAt!) bad.push("OTHER TIME");
              if (j.f(end.scheduledFor).slice(6) !== goal)
                bad.push("OTHER SLOT");
            }
            if (!becomes && !moved && see.adh !== look.adh)
              bad.push(`COUNTS ${look.adh} to ${see.adh}`);
            if (see.extra && !look.extra) bad.push("EXTRA");
            if (becomes && see.extra) bad.push("STILL EXTRA");
            if (
              see.missed.includes(`07-08 ${goal}`) ||
              (moved && see.missed.includes(`07-08 ${old}`))
            )
              bad.push("MISSED");
            if (moved && see.adh.split("/")[0] !== look.adh.split("/")[0])
              bad.push(`TAKEN COUNT ${look.adh} to ${see.adh}`);
            if (!becomes && !moved && see.today !== look.today)
              bad.push("TODAY DIFFERS");
            if (told.includes(goal)) bad.push("REMINDED");
            if (
              !new RegExp(`${goal}:taken`).test(see.today) &&
              !(plans.length === 1 && plans[0]!.every)
            )
              bad.push("TODAY DOES NOT SAY TAKEN");
            if (see.list.slice(4) === `07-08 ${goal}`)
              bad.push("LIST ASKS AGAIN");
            appendFileSync(
              OUT,
              `${bad.join("+") || "ok"} | ${name} | change ${change} | taken ${tookAt} | 13:00 ${noon} | ${doing} | ${said.join(" / ")} | ${j.f(before.scheduledFor).slice(6)}<-${j.f(before.takenAt).slice(6)} ${before.attributionSource} => ${mid ? `${j.f(mid.scheduledFor).slice(6)} ${mid.attributionSource}` : "-"} => ${end ? `${j.f(end.scheduledFor).slice(6)}<-${j.f(end.takenAt).slice(6)} ${end.attributionSource}` : "-"} | today ${look.today} => ${see.today} | counts ${look.adh} => ${see.adh} | list ${see.list}\n`,
            );
          }
}, 3_500_000);
