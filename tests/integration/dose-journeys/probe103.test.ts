import { POST as pagePOST } from "@/app/api/medications/[id]/intake/route";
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
it("one late take through two doors with two keys", async () => {
  const OUT = `${process.cwd()}/journeys-out/X103-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const day = (d: number, t: string) =>
    `2026-07-${String(d).padStart(2, "0")} ${t}`;
  const doors = ["row", "named", "page", "pinned"];
  for (const every of [1, 2, 7])
    for (const beside of [
      ...["09:05:07", "09:12:31"].flatMap((b) =>
        [5, 20, 90, 600, 1800, 6600, -90, -300].flatMap((x) => [
          `fixed 09:05 taken ${b}, ${x} s`,
          ...(x === 20 || x === 600
            ? [`counted 09:05 taken ${b}, ${x} s`]
            : []),
        ]),
      ),
    ])
      for (const one of doors)
        for (const two of [...doors, "same again", "nothing"]) {
          if (beside !== "alone" && two !== "nothing") continue;
          const j = new Journey(`x103-${++n}`);
          const t0 = j.t.bind(j);
          j.t = (x: string) =>
            new Date(+t0(x) + 1000 * Number(x.split(":")[2] ?? 0));
          const go: string[] = [];
          const due = 1 + every;
          const B = beside !== "alone";
          try {
            await j.start(day(1, "00:00"), [
              { key: "A", time: "09:00", every },
              ...(B
                ? [
                    {
                      key: "B",
                      time: "09:05",
                      ...(beside.startsWith("counted") && { every: 1 }),
                    },
                  ]
                : []),
            ]);
            await j.take(day(1, "09:00"), { named: day(1, "09:00") });
            await j.see(day(due, "09:04"));
            const row = await prisma.medicationIntakeEvent.findFirst({
              where: {
                medicationId: j.id,
                scheduledFor: j.t(day(due, "09:00")),
                deletedAt: null,
              },
            });
            if (B)
              await j.take(day(due, beside.match(/taken (\S+),/)![1]!), {
                named: day(due, "09:05"),
              });
            for (let d = due + 1; d <= due + every; d++) {
              await j.nightly(day(d, "03:30"));
              await j.see(day(d, "08:00"));
            }
            const at = day(due + every, "10:00");
            await j.take(at, { named: day(due, "09:00") });
            const slot = j.t(day(due, "09:00")),
              taken = new Date(
                +j.t(day(due, beside.match(/taken (\S+),/)![1]!)) +
                  1000 * +(beside.match(/(-?\d+) s/)?.[1] ?? 0),
              );
            const send = async (how: string, key: string): Promise<void> => {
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
                    headers: { "idempotency-key": key },
                    body: {
                      intakeId: row.id,
                      status: "taken",
                      takenAt: taken.toISOString(),
                    },
                  } as any,
                );
                go.push(
                  `row ${r.status}${r.data?.alreadyTaken ? " already" : ""}`,
                );
                return;
              }
              if (how === "page") {
                r = await callRoute(
                  pagePOST as any,
                  {
                    method: "POST",
                    route: "/api/medications/{id}/intake",
                    params: { id: j.id },
                    auth: j.auth,
                    body: {
                      skipped: false,
                      scheduledFor: slot.toISOString(),
                      takenAt: taken.toISOString(),
                      idempotencyKey: key,
                    },
                  } as any,
                );
                go.push(
                  `page ${r.status}${r.data?.alreadyTaken ? " already" : ""}${r.status > 299 ? " " + JSON.stringify(r.error).slice(0, 80) : ""}`,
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
                        scheduledFor: (how === "unnamed"
                          ? taken
                          : slot
                        ).toISOString(),
                        ...(how === "pinned" && {
                          forceSlotInstant: slot.toISOString(),
                        }),
                        takenAt: taken.toISOString(),
                        idempotencyKey: key,
                      },
                    ],
                  },
                } as any,
              );
              go.push(
                `${how} ${r.status}:${JSON.stringify(r.data ?? r.error ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1]}`,
              );
              if (
                how === "pinned" &&
                JSON.stringify(r.data ?? "").includes("force_slot")
              )
                await send("named", key);
            };
            vi.setSystemTime(+j.t(day(due + every, "12:10")));
            await send(one, `x103-${n}-a`);
            vi.setSystemTime(+j.t(day(due + every, "12:15")));
            if (two === "same again") await send(one, `x103-${n}-a`);
            else if (two !== "nothing") await send(two, `x103-${n}-b`);
            const rows = (
              await prisma.medicationIntakeEvent.findMany({
                where: {
                  medicationId: j.id,
                  deletedAt: null,
                  takenAt: { gte: j.t(day(due, "00:00")) },
                },
                orderBy: [{ takenAt: "asc" }],
              })
            ).map((x) => `${j.f(x.scheduledFor)}@${j.f(x.takenAt)}`);
            const want = B ? 3 : 2;
            const late = rows.filter(
              (x) =>
                x.slice(-11) >= day(due, "08:30").slice(5) &&
                x.slice(-11) < day(due, "12:00").slice(5),
            ).length;
            const held = rows.some((x) => x.endsWith(`@${at.slice(5)}`));
            appendFileSync(
              OUT,
              `${!held ? "FIRST TAKE GONE" : late > want - 1 ? "STORED TWICE" : late < want - 1 ? "TAKE LOST" : "ok"} | every ${every} | ${beside} | ${one} then ${two} | ${go.join(", ")} | ${rows.join(", ")}\n`,
            );
          } catch (e) {
            appendFileSync(
              OUT,
              `ERROR | every ${every} | ${beside} | ${one} then ${two} | ${String(e).slice(0, 200)}\n`,
            );
          }
        }
}, 2_400_000);
