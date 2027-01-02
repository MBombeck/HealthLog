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
it("a button after the plan changed", async () => {
  const OUT = `${process.cwd()}/journeys-out/X50.txt`;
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
  // A message of a dose, a change (or none), then a tap on it; the dose it means is the one that took its place.
  const W = (key: string, time: string, more: object = {}) =>
    ({ key, time, ...more }) as Plan;
  const cases: [
    string,
    string,
    Plan[],
    string,
    string,
    [string, Plan[] | null, string | null],
    string,
    string,
  ][] = [];
  const A = (o: object = {}) => W("A", "08:00", o),
    B = (o: object = {}) => W("B", "12:00", o);
  const R = { every: 7 },
    F = { days: "WE" };
  for (const [name, from, plans, other] of [
    ["daily 08:00 alone", "2026-07-07 00:00", [A()], null],
    ["daily 08:00 beside daily 12:00", "2026-07-07 00:00", [A(), B()], B()],
    ["weekly from the last 08:00 alone", "2026-07-01 00:00", [A(R)], null],
    [
      "weekly from the last 08:00 beside daily 12:00",
      "2026-07-01 00:00",
      [A(R), B()],
      B(),
    ],
    [
      "WE 08:00 beside weekly from the last 12:00",
      "2026-07-01 00:00",
      [A(F), B(R)],
      B(R),
    ],
  ] as [string, string, Plan[], Plan | null][]) {
    const own = plans[0]!;
    const rest = other ? [other] : [];
    for (const time of ["07:00", "09:00", "18:00"])
      for (const [when, tapAt] of [
        ["08:30", "08:40"],
        ["08:30", "19:10"],
        ["12:30", "12:40"],
      ] as const)
        for (const word of ["taken", "skip", "snooze"])
          for (const first of [false, true])
            cases.push([
              name,
              from,
              plans,
              word,
              tapAt,
              [when, [{ ...own, time }, ...rest], null],
              `2026-07-08 ${time}`,
              first ? "answered before the change" : "open",
            ]);
    for (const zone of ["Europe/Athens", "Europe/London", "America/New_York"])
      for (const word of ["taken", "skip"])
        cases.push([
          name,
          from,
          plans,
          word,
          "12:40",
          ["08:30", null, zone],
          "2026-07-08 08:00",
          "open",
        ]);
    for (const word of ["taken", "skip"])
      cases.push([
        name,
        from,
        plans,
        word,
        "12:40",
        ["08:30", null, null],
        "2026-07-08 08:00",
        "open",
      ]);
  }
  const { PUT: zonePUT } = await import("@/app/api/auth/me/timezone/route");
  for (const named of [true, false])
    for (const [
      name,
      from,
      plans,
      word,
      tapAt,
      [when, next, zone],
      want,
      state,
    ] of cases) {
      await truncateAllTables(prisma);
      const j = new Journey("Xo");
      await j.start(from, plans);
      const first = from.slice(0, 10);
      for (const p of plans)
        await j.take(`${first} ${String(p.time).replace(":00", ":03")}`, {
          named: `${first} ${p.time}`,
        });
      if (first === "2026-07-01" && plans.some((p) => !p.every && !p.days))
        for (let d = 2; d <= 7; d++)
          await j.take(`2026-07-0${d} 12:03`, { named: `2026-07-0${d} 12:00` });
      await prisma.user.update({
        where: { id: j.userId },
        data: {
          telegramEnabled: true,
          telegramChatId: "7777",
          telegramBotToken: encrypt("1:bot"),
        },
      });
      const line = await prisma.medicationSchedule.findFirstOrThrow({
        where: { medicationId: j.id, windowStart: "08:00" },
      });
      await prisma.telegramReminderMessage.create({
        data: {
          recipientUserId: j.userId,
          medicationId: j.id,
          scheduleId: line.id,
          chatId: "7777",
          messageId: 5,
          phase: "GREEN",
          date: "2026-07-08",
          timeOfDay: "08:00",
        },
      });
      if (state !== "open")
        await j.take("2026-07-08 08:20", { named: "2026-07-08 08:00" });
      vi.setSystemTime(j.t(`2026-07-08 ${when}`));
      let did = "no change";
      if (next) {
        const r: any = await callRoute(
          medPUT as any,
          {
            method: "PUT",
            route: "/api/medications/{id}",
            params: { id: j.id },
            auth: j.auth,
            body: { schedules: next.map(wire) },
          } as any,
        );
        did = `${when} moved to ${next[0]!.time}${r.status > 299 ? ` REFUSED ${r.status}` : ""}`;
      }
      if (zone) {
        const r: any = await callRoute(
          zonePUT as any,
          {
            method: "PUT",
            route: "/api/auth/me/timezone",
            auth: j.auth,
            body: { timezone: zone },
          } as any,
        );
        did = `${when} zone ${zone}${r.status > 299 ? ` REFUSED ${r.status}` : ""}`;
      }
      vi.setSystemTime(j.t(`2026-07-08 ${tapAt}`));
      if (zone) j.tz = zone;
      replies.length = 0;
      await handleCallback({
        update_id: 1,
        callback_query: {
          id: "tap",
          data: `${word}:${j.id}${word === "snooze" ? ":30" : ""}${named ? ":202607080800" : ""}`,
          message: { message_id: 5, chat: { id: 7777 }, from: { id: 1 } },
        },
      } as any);
      const all = (
        await prisma.medicationIntakeEvent.findMany({
          where: {
            medicationId: j.id,
            deletedAt: null,
            scheduledFor: { gt: j.t("2026-07-08 00:00") },
          },
          orderBy: { scheduledFor: "asc" },
        })
      ).filter((r) => (r.takenAt || r.skipped) && !(r as any).autoMissed);
      const got = all.map(
        (r) =>
          `${j.f(r.scheduledFor)} ${r.takenAt ? `taken ${j.f(r.takenAt).slice(6)}` : "skipped"}`,
      );
      const seen = await j.see(
        `2026-07-08 ${zone === "America/New_York" ? "06:50" : zone === "Europe/London" ? "11:45" : zone ? "13:45" : tapAt}`,
      );
      const other = all.filter((r) => j.f(r.scheduledFor).endsWith("12:00"));
      const answered = state !== "open";
      const open =
        new RegExp(
          `${want.slice(11)}:(due|overdue|missed|upcoming|pending)`,
        ).test(seen.today) || seen.list.includes(want.slice(5));
      const verdict = other.length
        ? "OTHER DOSE SILENCED"
        : all.length > 1
          ? "TWO DOSES"
          : word === "snooze"
            ? all.length === (answered ? 1 : 0)
              ? "ok"
              : "WRITTEN BY LATER"
            : all.length === 0
              ? open
                ? "NOT STORED, STILL ASKED"
                : "ANSWER LOST"
              : open
                ? "ASKED AGAIN"
                : answered && !all[0]!.takenAt
                  ? "TAKE LOST"
                  : "ok";
      say(
        `${verdict} | ${named ? "named button" : "old button"} | ${name} | ${state} | ${did} | ${tapAt} ${word} -> ${replies.join(" / ").split("\n")[0]} | got ${got.join(", ") || "-"} | today ${seen.today} | list ${seen.list.slice(4)}`,
      );
    }
}, 3_500_000);
