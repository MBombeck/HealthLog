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
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("two reminders of one morning", async () => {
  const OUT = `${process.cwd()}/journeys-out/X83-table.txt`;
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
              forceSlotInstant: j.t(name).toISOString(),
              takenAt: j.t(at).toISOString(),
              idempotencyKey: `x83-${n}-${at}-${name}`,
            },
          ],
        },
      } as any,
    );
    return `${r.status}:${JSON.stringify((r as any).body?.data ?? (r as any).json?.data ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1] ?? "?"}`;
  };
  for (const [from, to, after] of [
    [1, 2, 2],
    [1, 3, 3],
    [1, 7, 7],
    [2, 3, 3],
  ] as const)
    for (const gap of [1, 30, 125, 300])
      for (const way of ["phone", "telegram"]) {
        const j = new Journey(`x83-${++n}`);
        await j.start(day(1, "00:00"), [
          { key: "A", time: "09:00", every: from },
        ]);
        await j.take(day(1, "09:00"), { named: day(1, "09:00") });
        const c = 1 + from;
        await j.med(day(c, "12:00"), {
          schedules: [wire({ key: "A", time: "09:00", every: to })],
        });
        const sent: [string, string][] = [];
        for (let d = c + 1; d <= c + after; d++) {
          await j.nightly(day(d, "03:30"));
          for (const t of ["09:00", "09:05", "09:35", "10:05", "21:05"]) {
            if (d === c + after && t > "10:05") continue;
            j.at(day(d, t));
            vi.mocked(dispatchNotification).mockClear();
            await (handleReminderCheck as any)([]);
            for (const [p] of vi.mocked(dispatchNotification).mock.calls as any)
              if (p.metadata?.medicationId === j.id)
                sent.push([`${two(d)} ${t}`, j.f(p.metadata.scheduledAt)]);
          }
        }
        const names = [...new Set(sent.map((x) => x[1]))];
        const go: string[] = [];
        const at = (m: number) => {
          const t = 610 + m;
          return day(c + after, `${two(Math.floor(t / 60))}:${two(t % 60)}`);
        };
        const sch = await prisma.medicationSchedule.findFirstOrThrow({
          where: { medicationId: j.id },
        });
        for (const [i, name] of names.entries()) {
          const when = at(i * gap);
          try {
            if (way === "phone") go.push(await phone(j, when, `2026-${name}`));
            else {
              vi.setSystemTime(j.t(when));
              await prisma.telegramReminderMessage.create({
                data: {
                  recipientUserId: j.userId,
                  medicationId: j.id,
                  scheduleId: sch.id,
                  chatId: "c",
                  messageId: n * 10 + i,
                  phase: "ORANGE",
                  date: `2026-${name.slice(0, 5)}`,
                  timeOfDay: name.slice(6),
                } as any,
              });
              const r: any = await markMedicationTaken(
                j.userId,
                j.id,
                `x83-${n}-${i}`,
                "en",
                j.tz,
                {
                  chatId: "c",
                  messageId: n * 10 + i,
                  dose: {
                    date: `2026-${name.slice(0, 5)}`,
                    timeOfDay: name.slice(6),
                  },
                } as any,
              );
              go.push(String(r?.message ?? r));
            }
          } catch (e) {
            go.push(`ERROR ${String(e).slice(0, 90)}`);
          }
        }
        const rows = (
          await prisma.medicationIntakeEvent.findMany({
            where: {
              medicationId: j.id,
              deletedAt: null,
              takenAt: { not: null },
            },
            orderBy: { scheduledFor: "asc" },
          })
        )
          .slice(1)
          .map((x) => j.f(x.scheduledFor));
        appendFileSync(
          OUT,
          `${from} to ${to} | ${gap} min | ${way} | reminded of ${names.join(" and ")} | last day ${sent
            .filter((x) => x[0].startsWith(two(c + after)))
            .map((x) => `${x[0].slice(3)} for ${x[1]}`)
            .join(
              "; ",
            )} | ${go.join(" , ")} | stored ${rows.length}: ${rows.join(", ")}\n`,
        );
      }
}, 2_400_000);
