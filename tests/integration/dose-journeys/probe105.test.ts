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
it("one open dose, two devices online", async () => {
  const OUT = `${process.cwd()}/journeys-out/X105-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const day = (d: number, t: string) =>
    `2026-07-${String(d).padStart(2, "0")} ${t}`;
  const H = 3_600_000;
  const doors = ["row", "page", "page pin", "named", "pinned"];
  for (const every of [2, 3, 5, 7])
    for (const beside of ["alone", "daily 12:00 open"])
      for (const [when, off] of [
        ["5 h early", -5 * H],
        ["on time", 0],
        ["5 h late", 5 * H],
        ["1 day late", 24 * H],
        ["a dose late", every * 24 * H],
      ] as const)
        for (const one of doors) {
          const j = new Journey(`x105-${++n}`);
          const due = 1 + every;
          const slot = j.t(day(due, "14:00"));
          try {
            await j.start(day(1, "00:00"), [
              { key: "A", time: "14:00", every },
              ...(beside !== "alone" ? [{ key: "B", time: "12:00" }] : []),
            ]);
            await j.take(day(1, "14:00"), { named: day(1, "14:00") });
            const tick = new Date(+slot + off);
            const last = Math.floor(off / (24 * H)) + due;
            for (let d = 2; d <= last; d++) {
              await j.nightly(day(d, "03:30"));
              await j.see(day(d, "08:00"));
            }
            const row = await prisma.medicationIntakeEvent.findFirst({
              where: {
                medicationId: j.id,
                scheduledFor: slot,
                deletedAt: null,
              },
            });
            const own = () =>
              prisma.medicationIntakeEvent.findMany({
                where: {
                  medicationId: j.id,
                  deletedAt: null,
                  takenAt: { gt: j.t(day(1, "23:00")) },
                },
                orderBy: { createdAt: "asc" },
              });
            let k = 0;
            const send = async (
              how: string,
              at: Date,
              taken: Date,
            ): Promise<string> => {
              vi.setSystemTime(at);
              const key = `x105-${n}-${++k}`;
              let r: any;
              if (how === "row") {
                if (!row) return "no row";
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
                return `${r.status}${r.data?.alreadyTaken ? " already" : ""}`;
              }
              if (how.startsWith("page")) {
                r = await callRoute(
                  pagePOST as any,
                  {
                    method: "POST",
                    route: "/api/medications/{id}/intake",
                    params: { id: j.id },
                    auth: j.auth,
                    body: {
                      skipped: false,
                      ...(how === "page"
                        ? { scheduledFor: slot.toISOString() }
                        : { forceSlotInstant: slot.toISOString() }),
                      takenAt: taken.toISOString(),
                      idempotencyKey: key,
                    },
                  } as any,
                );
                return `${r.status}${r.data?.alreadyTaken ? " already" : ""}`;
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
                        scheduledFor: slot.toISOString(),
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
              const a = JSON.stringify(r.data ?? r.error ?? "").match(
                /"status":"([a-zA-Z_]+)"/,
              )?.[1];
              return how === "pinned" && a === "skipped"
                ? `skipped, by name ${await send("named", at, taken)}`
                : `${r.status}:${a}`;
            };
            const first = await send(
              row || one !== "row" ? one : "page pin",
              tick,
              tick,
            );
            const kept = await own();
            if (kept.length !== 1) {
              appendFileSync(
                OUT,
                `FIRST ${kept.length} STORED | every ${every} | ${beside} | ${when} | ${one} | ${first}\n`,
              );
              continue;
            }
            const later = (min: number) => new Date(+tick + min * 60_000);
            const tries: [string, Date, Date][] = [
              ["now, 20 s later", later(0.34), later(0.34)],
              ["now, 75 min later", later(75), later(75)],
              ["the planned time", later(76), slot],
              ["now, 400 min later", later(400), later(400)],
              ["its own day, 14:03", later(401), new Date(+slot + 180_000)],
            ];
            for (const [what, at, taken] of tries) {
              if (taken > at) continue;
              for (const two of doors) {
                const a = await send(two, at, taken);
                const rows = await own();
                const apart = Math.abs(+taken - +tick) / (24 * H);
                const limit = every - Math.min(1, every / 2);
                const want =
                  what.startsWith("its own") && apart >= limit ? 2 : 1;
                const same = rows.some(
                  (r) => r.id === kept[0]!.id && +r.takenAt! === +tick,
                );
                appendFileSync(
                  OUT,
                  `${!same ? "FIRST CHANGED" : rows.length === want ? (want === 2 ? "ok, own entry" : "ok") : rows.length > want ? "STORED TWICE" : a === "422" ? "ok, refused" : "ONE ENTRY"} | every ${every} | ${beside} | ${when} | ${one} then ${two} | ${what} | ${first}, ${a} | ${rows.map((x) => `${j.f(x.scheduledFor)}@${j.f(x.takenAt)}`).join(", ")}\n`,
                );
                await prisma.medicationIntakeEvent.deleteMany({
                  where: {
                    id: {
                      in: rows
                        .filter((r) => r.id !== kept[0]!.id)
                        .map((r) => r.id),
                    },
                  },
                });
                if (!same)
                  await prisma.medicationIntakeEvent.update({
                    where: { id: kept[0]!.id },
                    data: {
                      takenAt: tick,
                      scheduledFor: kept[0]!.scheduledFor,
                    },
                  });
              }
            }
          } catch (e) {
            appendFileSync(
              OUT,
              `ERROR | every ${every} | ${beside} | ${when} | ${one} | ${String(e).slice(0, 200)}\n`,
            );
          }
        }
}, 2_400_000);
