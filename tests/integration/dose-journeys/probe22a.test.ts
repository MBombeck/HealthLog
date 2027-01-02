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
/** A taken dose gets another time that is the other dose's: both stay, each on its slot, neither asked again. */
it("edited onto the other dose", async () => {
  const OUT = `${process.cwd()}/journeys-out/R22a.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const D = "2026-07-08";
  let n = 0;
  const two: Plan[] = [{ key: "A", time: ["08:00", "13:00"] }];
  const lines: Plan[] = [
    { key: "A", time: "08:00" },
    { key: "B", time: "13:00" },
  ];
  const roll: Plan[] = [
    { key: "A", time: "08:00" },
    { key: "B", time: "13:00", every: 7 },
  ];
  const roll2: Plan[] = [
    { key: "A", time: "08:00", every: 7 },
    { key: "B", time: "13:00" },
  ];
  const sets: [string, Plan[], Plan[]?][] = [
    ["08+13", two],
    ["two lines 08, 13", lines],
    ["08, every 7 at 13", roll],
    ["every 7 at 08, 13", roll2],
    [
      "08+12 changed to 08+13 at 10:00",
      [{ key: "A", time: ["08:00", "12:00"] }],
      two,
    ],
    [
      "07+13 changed to 08+13 at 10:00",
      [{ key: "A", time: ["07:00", "13:00"] }],
      two,
    ],
    [
      "07 and every 7 at 13, changed to 08",
      [
        { key: "A", time: "07:00" },
        { key: "B", time: "13:00", every: 7 },
      ],
      roll,
    ],
  ];
  const ways = [
    "page",
    "page, with the planned time",
    "row",
    "row, naming the other slot",
    "page, naming the other slot",
    "phone bulk, own slot",
    "bulk, own slot",
    "bulk, same key",
  ];
  for (const [name, plans, after] of sets)
    for (const which of ["morning"] as string[])
      for (const to of which === "morning"
        ? ["13:00", "13:01", "10:45"]
        : ["08:00", "08:01", "10:15"])
        for (const first of ["page", "phone"])
          for (const way of ways) {
            await truncateAllTables(prisma);
            const j = new Journey("P22");
            await j.start("2026-07-01 00:00", plans);
            await prisma.session.updateMany({
              data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
            });
            const m0 = [plans[0]!.time].flat()[0]!;
            const k0 =
              plans.length > 1
                ? (plans[1]!.time as string)
                : (plans[0]!.time as string[])[1]!;
            for (const k of [1, 2, 3, 4, 5, 6, 7])
              for (const [t, p] of [
                [m0, plans[0]!],
                [k0, plans[1] ?? plans[0]!],
              ] as [string, Plan][])
                if (!p.every || k === 1)
                  await j.take(`2026-07-0${k} ${t}`, {
                    named: `2026-07-0${k} ${t}`,
                  });
            const keys: Record<string, string> = {};
            const send = async (
              at: string,
              slot: string,
              body: any,
              key: string,
            ) => {
              vi.setSystemTime(+j.t(at));
              const s = j.t(`${D} ${slot}`).toISOString();
              return first === "phone" || body.bulk
                ? callRoute(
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
                            forceSlotInstant: s,
                            takenAt: j.t(at).toISOString(),
                          },
                        ],
                      },
                    } as any,
                  )
                : callRoute(
                    intakePOST as any,
                    {
                      method: "POST",
                      route: "/api/medications/{id}/intake",
                      params: { id: j.id },
                      auth: j.auth,
                      headers: { "idempotency-key": key },
                      body: {
                        skipped: false,
                        scheduledFor: s,
                        takenAt: j.t(at).toISOString(),
                      },
                    } as any,
                  );
            };
            keys.morning = `r22-key-${++n}`;
            keys.noon = `r22-key-${++n}`;
            await j.see(`${D} 06:30`);
            await send(`${D} ${m0.slice(0, 3)}02`, m0, {}, keys.morning);
            if (after)
              await j.med(
                `${D} 10:00`,
                { schedules: after.map(wire) },
                "change",
              );
            await j.see(`${D} 12:55`);
            await send(`${D} 13:02`, "13:00", {}, keys.noon);
            const before = await j.see(`${D} 13:30`);
            const live = async () =>
              (
                await prisma.medicationIntakeEvent.findMany({
                  where: {
                    medicationId: j.id,
                    deletedAt: null,
                    scheduledFor: {
                      gte: j.t(`${D} 00:00`),
                      lt: j.t(`${D} 23:59`),
                    },
                  },
                  orderBy: { createdAt: "asc" },
                })
              ).filter((r) => r.takenAt);
            const rows = await live();
            const row = rows.find((r) =>
              j
                .f(r.scheduledFor)
                .endsWith(which === "morning" ? "08:00" : "13:00"),
            );
            if (!row || rows.length !== 2) {
              appendFileSync(
                OUT,
                `SETUP | ${name} | ${which} | ${first} | ${rows.map((r) => `${j.f(r.scheduledFor)}<-${j.f(r.takenAt)}`).join()} ${before.today}\n`,
              );
              break;
            }
            const own = row.scheduledFor.toISOString(),
              other = rows
                .find((r) => r.id !== row.id)!
                .scheduledFor.toISOString();
            const takenAt = j.t(`${D} ${to}`).toISOString();
            vi.setSystemTime(+j.t(`${D} 13:31`));
            const put = (body: any) =>
              callRoute(
                intakePUT as any,
                {
                  method: "PUT",
                  route: "/api/medications/{id}/intake/{eventId}",
                  params: { id: j.id, eventId: row.id },
                  auth: j.auth,
                  body,
                } as any,
              );
            const status = (body: any) =>
              callRoute(
                statusPOST as any,
                {
                  method: "POST",
                  route: "/api/medications/intake",
                  auth: j.auth,
                  body: { intakeId: row.id, status: "taken", ...body },
                } as any,
              );
            const bulk = (body: any, key = `r22-key-${++n}`) =>
              callRoute(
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
                        takenAt,
                        ...body,
                      },
                    ],
                  },
                } as any,
              );
            const r: any =
              way === "page"
                ? await put({ takenAt })
                : way === "page, with the planned time"
                  ? await put({ takenAt, scheduledFor: own })
                  : way === "row"
                    ? await status({ takenAt })
                    : way === "row, naming the other slot"
                      ? await status({ takenAt, forceSlotInstant: other })
                      : way === "page, naming the other slot"
                        ? await put({ takenAt, forceSlotInstant: other })
                        : way === "phone bulk, own slot"
                          ? await bulk({
                              scheduledFor: own,
                              forceSlotInstant: own,
                            })
                          : way === "bulk, own slot"
                            ? await bulk({ scheduledFor: own })
                            : await bulk({ scheduledFor: own }, keys[which]);
            const now = await live();
            const see = await j.see(`${D} 13:32`);
            vi.mocked(dispatchNotification).mockClear();
            for (const h of ["13:45", "14:10", "15:10", "18:10", "22:10"]) {
              j.at(`${D} ${h}`);
              await (handleReminderCheck as any)([]);
            }
            const told = vi
              .mocked(dispatchNotification)
              .mock.calls.map(([p]: any) => j.f(p.metadata.scheduledAt));
            const show = (x: typeof now) =>
              x
                .map(
                  (q) =>
                    `${j.f(q.scheduledFor).slice(6)}<-${j.f(q.takenAt).slice(6)}`,
                )
                .sort()
                .join(" ");
            const naming = way.includes("naming");
            const edited = now.find((q) => q.id === row.id);
            const bad: string[] = [];
            if (now.length !== 2) bad.push(`${now.length} ROWS`);
            if (
              new Set(now.map((q) => +q.scheduledFor)).size !== now.length ||
              now
                .map((q) => j.f(q.scheduledFor).slice(6))
                .sort()
                .join() !== "08:00,13:00"
            )
              bad.push("OFF THE SLOTS");
            if (see.adh !== before.adh)
              bad.push(`COUNTS ${before.adh} to ${see.adh}`);
            if (see.extra !== before.extra) bad.push("EXTRA");
            if (see.missed !== before.missed) bad.push("MISSED");
            if (/due|overdue|missed/.test(see.today))
              bad.push("ASKED AGAIN ON TODAY");
            if (see.list.slice(4) < "07-08 13:33") bad.push("LIST ASKS AGAIN");
            if (told.length) bad.push("REMINDED");
            if (naming && r.status !== 422)
              bad.push(`NAMED A TAKEN SLOT: ${r.status}`);
            if (
              !naming &&
              way !== "bulk, same key" &&
              r.status === 200 &&
              way.startsWith("p") &&
              !way.startsWith("phone") &&
              edited &&
              +edited.takenAt! !== +new Date(takenAt)
            )
              bad.push("TIME NOT CHANGED");
            const otherNow = now.find((q) => q.id !== row.id);
            const otherWas = rows.find((q) => q.id !== row.id)!;
            if (
              otherNow &&
              (otherNow.id !== otherWas.id ||
                +otherNow.takenAt! !== +otherWas.takenAt!)
            )
              bad.push("THE OTHER TAKE CHANGED");
            appendFileSync(
              OUT,
              `${bad.join("+") || "ok"} | ${name} | ${which} to ${to} | first by ${first} | ${way} | ${r.status} ${r.error ?? ""}${r.data?.entries?.[0]?.status ?? ""} | ${show(rows)} => ${show(now)} | today ${see.today} | list ${see.list} | counts ${see.adh}\n`,
            );
          }
}, 3_500_000);
