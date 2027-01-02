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
import { PUT as medPUT } from "@/app/api/medications/[id]/route";
import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { handleCallback } from "@/lib/telegram-webhook-handlers";
import { encrypt } from "@/lib/crypto";
const replies = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  answerTelegramCallbackQuery: vi.fn(
    async (_b: string, _i: string, text: string) => {
      replies.push(text);
    },
  ),
  deleteMessage: vi.fn(async () => {}),
}));
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("every pair of taps on the messages in the chat", async () => {
  const OUT = `${process.cwd()}/journeys-out/X49n.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const say = (x: string) => appendFileSync(OUT, x + "\n");
  let n = 0;
  const rows = async (j: Journey, tag: string) => {
    for (const r of await prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: j.id,
        deletedAt: null,
        scheduledFor: { gt: new Date(Date.now() - 3 * 864e5) },
      },
      orderBy: { scheduledFor: "asc" },
    }))
      say(
        `      ${tag} row ${j.f(r.scheduledFor)} taken ${r.takenAt ? j.f(r.takenAt) : "-"} ${r.skipped ? "skipped" : ""} ${(r as any).attributionSource} ${(r as any).source}`,
      );
  };
  const see = async (j: Journey, t: string) => {
    const s = await j.see(t);
    say(
      `   ${t} | today ${s.today} | list ${s.list.slice(4)} | counts ${s.adh} | extra ${s.extra || "-"}`,
    );
  };
  const bulk = async (j: Journey, t: string, slot?: string) => {
    vi.setSystemTime(j.t(t));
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
              idempotencyKey: `v42-${++n}`,
              skipped: false,
              takenAt: new Date().toISOString(),
              ...(slot && { scheduledFor: j.t(slot).toISOString() }),
            },
          ],
        },
      } as any,
    );
    say(
      `   ${t} bulk ${slot ?? "no name"} -> ${JSON.stringify(r.data?.entries?.[0] ?? r).slice(0, 160)}`,
    );
  };
  const change = async (j: Journey, t: string, schedules: unknown[]) => {
    vi.setSystemTime(j.t(t));
    const r: any = await callRoute(
      medPUT as any,
      {
        method: "PUT",
        route: "/api/medications/{id}",
        params: { id: j.id },
        auth: j.auth,
        body: { schedules },
      } as any,
    );
    say(
      `   ${t} change -> ${r.status} ${r.status > 299 ? JSON.stringify(r).slice(0, 300) : ""}`,
    );
  };
  const kinds: [string, string, any[], boolean][] = [
    [
      "one daily line 08:00 and 12:00",
      "2026-07-07 00:00",
      [{ key: "A", time: ["08:00", "12:00"] }],
      true,
    ],
    [
      "two daily lines 08:00, 12:00",
      "2026-07-07 00:00",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "12:00" },
      ],
      true,
    ],
    [
      "two weekly from the last 08:00, 12:00",
      "2026-07-01 00:00",
      [
        { key: "A", every: 7, time: "08:00" },
        { key: "B", every: 7, time: "12:00" },
      ],
      false,
    ],
    [
      "Wednesdays 08:00 and weekly from the last 12:00",
      "2026-07-01 00:00",
      [
        { key: "A", days: "WE", time: "08:00" },
        { key: "B", every: 7, time: "12:00" },
      ],
      false,
    ],
  ];
  const M: Record<number, [string, string, string, string]> = {
    0: ["2026-07-07", "12:00", "ORANGE", "yesterday's 12:00"],
    1: ["2026-07-08", "08:00", "GREEN", "08:00"],
    2: ["2026-07-08", "08:00", "YELLOW", "08:00 again"],
    3: ["2026-07-08", "12:00", "GREEN", "12:00"],
  };
  const words = ["taken", "skip", "snooze", "ack"];
  let i = 0;
  for (const [kind, from, plans, withYesterday] of kinds)
    for (const m1 of [0, 1, 2, 3])
      for (const m2 of [0, 1, 2, 3])
        for (const w1 of words)
          for (const w2 of words) {
            if (!withYesterday && (m1 === 0 || m2 === 0)) continue;
            if (w2 === "ack" || (w2 === "snooze" && w1 !== "taken")) continue;
            i++;
            const second = i % 2 ? "12:05" : "14:30";
            await truncateAllTables(prisma);
            const j = new Journey("Xo");
            await j.start(from, plans as Plan[]);
            const first = from.slice(0, 10);
            await j.take(`${first} 08:03`, { named: `${first} 08:00` });
            if (!withYesterday)
              await j.take(`${first} 12:03`, { named: `${first} 12:00` });
            await prisma.user.update({
              where: { id: j.userId },
              data: {
                telegramEnabled: true,
                telegramChatId: "7777",
                telegramBotToken: encrypt("1:bot"),
              },
            });
            const lines = await prisma.medicationSchedule.findMany({
              where: { medicationId: j.id },
              orderBy: { windowStart: "asc" },
            });
            for (const m of [0, 1, 2, 3]) {
              if (m === 0 && !withYesterday) continue;
              await prisma.telegramReminderMessage.create({
                data: {
                  recipientUserId: j.userId,
                  medicationId: j.id,
                  scheduleId: lines[m % 3 === 0 ? lines.length - 1 : 0]!.id,
                  chatId: "7777",
                  messageId: m + 1,
                  phase: M[m]![2] as "GREEN",
                  date: M[m]![0],
                  timeOfDay: M[m]![1],
                },
              });
            }
            const wanted = new Map<string, string>();
            const said: string[] = [];
            for (const [at, m, word] of [
              ["12:04", m1, w1],
              [second, m2, w2],
            ] as const) {
              const dose = `${M[m]![0]} ${M[m]![1]}`;
              if (word === "taken") wanted.set(dose, "taken");
              if (word === "skip" && wanted.get(dose) !== "taken")
                wanted.set(dose, "skipped");
              vi.setSystemTime(j.t(`2026-07-08 ${at}`));
              replies.length = 0;
              await handleCallback({
                update_id: 1,
                callback_query: {
                  id: "tap",
                  data: `${word}:${j.id}${word === "snooze" ? ":30" : ""}${word === "ack" ? "" : `:${(M[m]![0] + M[m]![1]).replace(/\D/g, "")}`}`,
                  message: {
                    message_id: m + 1,
                    chat: { id: 7777 },
                    from: { id: 1 },
                  },
                },
              } as any);
              said.push(
                `${at} ${word} on ${M[m]![3]} -> ${replies.join(" / ").split("\n")[0]}`,
              );
            }
            const all = (
              await prisma.medicationIntakeEvent.findMany({
                where: {
                  medicationId: j.id,
                  deletedAt: null,
                  scheduledFor: { gt: j.t("2026-07-07 09:00") },
                },
                orderBy: { scheduledFor: "asc" },
              })
            ).filter((r) => (r.takenAt || r.skipped) && !(r as any).autoMissed);
            const got = new Map(
              all.map((r) => [
                `2026-${j.f(r.scheduledFor)}`,
                r.takenAt ? "taken" : "skipped",
              ]),
            );
            const wrong = [...got.keys()].filter((k) => !wanted.has(k));
            const doses = [
              "2026-07-07 12:00",
              "2026-07-08 08:00",
              "2026-07-08 12:00",
            ];
            const lost = [...wanted].filter(([k, v]) => got.get(k) !== v);
            say(
              `${wrong.some((k) => doses.includes(k)) ? "OTHER DOSE SILENCED" : wrong.length ? "SURPLUS DOSE" : lost.length ? "ANSWER LOST" : "ok"} | ${kind} | ${said.join(" | ")} | wanted ${[...wanted].map((x) => x.join(" ").slice(5)).join(", ") || "-"} | got ${[...got].map((x) => x.join(" ").slice(5)).join(", ") || "-"}`,
            );
          }
}, 3_500_000);
