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
it("a missed dose and a change in the evening", async () => {
  const OUT = `${process.cwd()}/journeys-out/X48.txt`;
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
  const kinds: [string, string, any[]][] = [
    [
      "two daily lines 08:00, 12:00",
      "2026-07-07 00:00",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "12:00" },
      ],
    ],
    [
      "two weekly from the last 08:00, 12:00",
      "2026-07-01 00:00",
      [
        { key: "A", every: 7, time: "08:00" },
        { key: "B", every: 7, time: "12:00" },
      ],
    ],
    [
      "Wednesdays 08:00 and weekly from the last 12:00",
      "2026-07-01 00:00",
      [
        { key: "A", days: "WE", time: "08:00" },
        { key: "B", every: 7, time: "12:00" },
      ],
    ],
  ];
  const taps: [string, [string, number][]][] = [
    [
      "first message of 08:00 at 12:04, message of 12:00 at 12:05",
      [
        ["12:04", 1],
        ["12:05", 3],
      ],
    ],
    [
      "first of 08:00 at 11:20, second of 08:00 at 11:35",
      [
        ["11:20", 1],
        ["11:35", 2],
      ],
    ],
    [
      "first of 08:00 at 12:04, second of 08:00 at 14:30",
      [
        ["12:04", 1],
        ["14:30", 2],
      ],
    ],
    [
      "first of 08:00 at 09:00, second of 08:00 at 12:20",
      [
        ["09:00", 1],
        ["12:20", 2],
      ],
    ],
    [
      "first of 08:00 at 09:00, message of 12:00 at 12:20",
      [
        ["09:00", 1],
        ["12:20", 3],
      ],
    ],
    [
      "message of 12:00 at 12:04, first of 08:00 at 12:05",
      [
        ["12:04", 3],
        ["12:05", 1],
      ],
    ],
    [
      "message of 12:00 at 12:04, first of 08:00 at 14:30",
      [
        ["12:04", 3],
        ["14:30", 1],
      ],
    ],
  ];
  for (const [kind, from, plans] of kinds)
    for (const word of ["taken", "skip"])
      for (const [title, list] of taps) {
        await truncateAllTables(prisma);
        const j = new Journey("Xo");
        await j.start(from, plans as Plan[]);
        const first = from.slice(0, 10);
        await j.take(`${first} 08:03`, { named: `${first} 08:00` });
        await j.take(`${first} 12:03`, { named: `${first} 12:00` });
        const user = (
          await prisma.medication.findUniqueOrThrow({ where: { id: j.id } })
        ).userId;
        await prisma.user.update({
          where: { id: user },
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
        const sentAt: Record<number, string> = {
          1: "08:02",
          2: "09:02",
          3: "12:02",
        };
        let done = new Set<number>();
        const send = async (upTo: string) => {
          for (const m of [1, 2, 3])
            if (!done.has(m) && sentAt[m]! <= upTo) {
              done.add(m);
              await prisma.telegramReminderMessage.create({
                data: {
                  recipientUserId: user,
                  medicationId: j.id,
                  scheduleId: lines[m === 3 ? 1 : 0]!.id,
                  chatId: "7777",
                  messageId: m,
                  phase: m === 2 ? "YELLOW" : "GREEN",
                  date: "2026-07-08",
                  timeOfDay: m === 3 ? "12:00" : "08:00",
                },
              });
            }
        };
        say(`## ${kind} | ${word} | ${title}`);
        for (const [at, m] of list) {
          await send(at);
          vi.setSystemTime(j.t(`2026-07-08 ${at}`));
          replies.length = 0;
          await handleCallback({
            update_id: 1,
            callback_query: {
              id: "tap",
              data: `${m === list[0]![1] ? word : "taken"}:${j.id}`,
              message: { message_id: m, chat: { id: 7777 }, from: { id: 1 } },
            },
          } as any);
          say(`   ${at} tap on message ${m} -> ${replies.join(" / ")}`);
        }
        await rows(j, "after");
        const at = async (t: string) => {
          const r = await prisma.medicationIntakeEvent.findFirst({
            where: {
              medicationId: j.id,
              deletedAt: null,
              scheduledFor: j.t(`2026-07-08 ${t}`),
            },
          });
          return !!r && (!!r.takenAt || r.skipped);
        };
        const [a8, a12] = [await at("08:00"), await at("12:00")];
        const [w8, w12] = [
          list.some((x) => x[1] !== 3),
          list.some((x) => x[1] === 3),
        ];
        say(
          `${a8 === w8 && a12 === w12 ? "ok" : a12 && !w12 ? "OTHER DOSE SILENCED" : "TAKE NOT ON ITS DOSE"} | ${kind} | ${word} | ${title}`,
        );
        await see(j, "2026-07-08 14:40");
      }
}, 3_500_000);
