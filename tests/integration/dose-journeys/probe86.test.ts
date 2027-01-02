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
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("old time and new time", async () => {
  const OUT = `${process.cwd()}/journeys-out/X86-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const two = (x: number) => String(x).padStart(2, "0");
  const day = (d: number, t: string) => `2026-07-${two(d)} ${t}`;
  const phone = async (j: Journey, at: string, name: string) => {
    vi.setSystemTime(j.t(at));
    const r = await callRoute(
      bulkPOST as any,
      {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth: j.auth,
        body: {
          entries: [
            {
              medicationId: j.id,
              scheduledFor: j.t(name).toISOString(),
              takenAt: j.t(at).toISOString(),
              idempotencyKey: `x86-${n}-${at}-${name}`,
            },
          ],
        },
      } as any,
    );
    return `${r.status}:${JSON.stringify((r as any).body?.data ?? (r as any).json?.data ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1] ?? "?"}`;
  };
  for (const every of [1, 3])
    for (const [was, is] of [
      ["20:00", "19:00"],
      ["09:00", "12:00"],
      ["09:00", "18:00"],
    ] as const)
      for (const after of [0, 1, 3])
        for (const order of ["new, old", "old, new"])
          for (const gap of [1, 30, 119, 125, 300])
            for (const way of ["telegram", "pinned"]) {
              const j = new Journey(`x86-${++n}`);
              await j.start(day(1, "00:00"), [{ key: "A", time: was, every }]);
              await j.take(day(1, was), { named: day(1, was) });
              const c = 1 + every;
              await j.med(day(c, "22:00"), {
                schedules: [wire({ key: "A", time: is, every })],
              });
              for (let d = c + 1; d <= c + after; d++)
                await j.nightly(day(d, "03:30"));
              const at = (m: number) => {
                const t = (after === 0 ? 22 * 60 + 5 : 600) + m;
                return day(
                  c + after + Math.floor(t / 1440),
                  `${two(Math.floor((t % 1440) / 60))}:${two(t % 60)}`,
                );
              };
              const s: any = await j.see(at(0));
              const fresh = `2026-${s.list.slice(4).trim()}`;
              const old = day(c, was);
              const go: string[] = [];
              const tap = async (when: string, name: string) => {
                try {
                  if (way === "pinned") {
                    vi.setSystemTime(j.t(when));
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
                              scheduledFor: j.t(name).toISOString(),
                              forceSlotInstant: j.t(name).toISOString(),
                              takenAt: j.t(when).toISOString(),
                              idempotencyKey: `x86-${n}-${when}-${name}`,
                            },
                          ],
                        },
                      } as any,
                    );
                    go.push(
                      `${r.status}:${JSON.stringify(r.data ?? r.body?.data ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1] ?? "?"}`,
                    );
                  } else {
                    vi.setSystemTime(j.t(when));
                    const sch =
                      await prisma.medicationSchedule.findFirstOrThrow({
                        where: { medicationId: j.id },
                      });
                    const d = {
                      date: name.slice(0, 10),
                      timeOfDay: name.slice(11),
                    };
                    const m = n * 10 + go.length;
                    await prisma.telegramReminderMessage.create({
                      data: {
                        recipientUserId: j.userId,
                        medicationId: j.id,
                        scheduleId: sch.id,
                        chatId: "c",
                        messageId: m,
                        phase: "ORANGE",
                        ...d,
                      } as any,
                    });
                    const r: any = await markMedicationTaken(
                      j.userId,
                      j.id,
                      `x86-${n}-${go.length}`,
                      "en",
                      j.tz,
                      { chatId: "c", messageId: m, dose: d } as any,
                    );
                    go.push(String(r?.message ?? r).slice(0, 60));
                  }
                } catch (e) {
                  go.push(`ERROR ${String(e).slice(0, 90)}`);
                }
              };
              const names = order === "new, old" ? [fresh, old] : [old, fresh];
              await tap(at(0), names[0]!);
              await tap(at(gap), names[1]!);
              const e: any = await j.see(at(gap + 3));
              const rows = (
                await prisma.medicationIntakeEvent.findMany({
                  where: {
                    medicationId: j.id,
                    deletedAt: null,
                    takenAt: { not: null },
                  },
                  orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
                })
              )
                .slice(1)
                .map((x) => j.f(x.scheduledFor));
              appendFileSync(
                OUT,
                `every ${every} | ${was} to ${is} | +${after} d | ${order} | ${gap} min | ${way} | list ${fresh.slice(5)} | ${go.join(" , ")} | stored ${rows.length}: ${rows.join(", ")} | next ${e.list.slice(4)} ${e.card}\n`,
              );
            }
}, 2_400_000);
