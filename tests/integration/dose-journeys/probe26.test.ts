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
/** The dose of the day is taken, then the plan is changed to one with a dose today: nothing of today is asked for again. */
it("taken, then another kind of plan", async () => {
  const OUT = `${process.cwd()}/journeys-out/Y26.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const D = "2026-07-08";
  const A = (time: string, more: object = {}) =>
    ({ key: "A", time, ...more }) as Plan;
  const B = { key: "B", time: "21:00" } as Plan;
  for (const beside of [false, true])
    for (const [b, before] of [
      ["every 2", A("08:00", { every: 2 })],
      ["every 7", A("08:00", { every: 7 })],
      ["daily", A("08:00")],
      ["WE", A("08:00", { days: "WE" })],
    ] as [string, Plan][])
      for (const [a, after] of [
        ["daily 08", A("08:00")],
        ["daily 07", A("07:00")],
        ["daily 18", A("18:00")],
        ["WE 08", A("08:00", { days: "WE" })],
        ["every 2 08", A("08:00", { every: 2 })],
        ["every 3 18", A("18:00", { every: 3 })],
        ["WE,SA 18", A("18:00", { days: "WE,SA" })],
        ["every 7 07", A("07:00", { every: 7 })],
      ] as [string, Plan][])
        for (const how of ["named", "unnamed", "skipped", "open"])
          for (const at of ["07:10", "08:00", "08:02", "11:30"]) {
            if (
              (how === "skipped" && at !== "08:02") ||
              (how === "open" && at !== "11:30")
            )
              continue;
            if (a === `${b} 08`) continue;
            await truncateAllTables(prisma);
            const j = new Journey("P26");
            const gap = before.every ?? (before.days ? 7 : 1);
            const start = 8 - gap * Math.floor(7 / gap);
            await j.start(
              `2026-07-0${start} 00:00`,
              beside ? [before, B] : [before],
            );
            await prisma.session.updateMany({
              data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
            });
            for (let d = start; d < 8; d++) {
              if ((d - start) % gap === 0)
                await j.take(`2026-07-0${d} 08:00`, {
                  named: `2026-07-0${d} 08:00`,
                });
              if (beside)
                await j.take(`2026-07-0${d} 21:00`, {
                  named: `2026-07-0${d} 21:00`,
                });
            }
            await j.see(`${D} 07:05`);
            if (how !== "open")
              await j.take(
                `${D} ${at}`,
                how === "skipped"
                  ? { named: `${D} 08:00`, skip: true }
                  : how === "named"
                    ? { named: `${D} 08:00` }
                    : {},
              );
            const one = await j.see(
              `${D} ${at.slice(0, 3)}${+at.slice(3) + 1}`.replace(
                /:(\d)$/,
                ":0$1",
              ),
            );
            await j.med(
              `${D} 11:40`,
              { schedules: [wire(after), ...(beside ? [wire(B)] : [])] },
              "change",
            );
            const two = await j.see(`${D} 11:41`);
            vi.mocked(dispatchNotification).mockClear();
            for (let h = 12; h < 24; h++)
              for (const m of ["15", "45"]) {
                j.at(`${D} ${h}:${m}`);
                await (handleReminderCheck as any)([]);
              }
            const told = [
              ...new Set(
                vi
                  .mocked(dispatchNotification)
                  .mock.calls.map(([p]: any) => j.f(p.metadata.scheduledAt)),
              ),
            ].filter((s) => !s.endsWith("21:00"));
            const night = await j.see(`${D} 23:50`);
            const own = (s: string) =>
              s.split(" ").filter((x) => x && !x.startsWith("21:00"));
            const bad: string[] = [];
            const done = how === "skipped" ? ":skipped" : ":taken";
            const lines = own(two.today);
            const openLines = lines.filter((x) => !/:(taken|skipped)$/.test(x));
            if (how === "open") {
              if (openLines.length !== 1 || lines.length !== 1)
                bad.push(`TODAY HAS ${openLines.length} OPEN`);
              if (/pending/.test(two.today)) bad.push("STATELESS");
              if (!/07-08 (?!21)/.test(two.list)) bad.push("LIST DOES NOT ASK");
              else if (
                openLines[0] &&
                !two.list.endsWith(openLines[0].slice(0, 5))
              )
                bad.push("LIST DIFFERS");
            } else {
              if (openLines.length) bad.push("TODAY OFFERS IT");
              if (lines.filter((x) => x.endsWith(done)).length !== 1)
                bad.push("TODAY ANSWERED");
              if (/07-08 (?!21)/.test(two.list)) bad.push("LIST ASKS");
              if (told.length) bad.push("REMINDED");
            }
            if (how !== "open" && (String(two.missed) || String(night.missed)))
              bad.push("MISSED");
            appendFileSync(
              OUT,
              `${bad.join("+") || "ok"} | ${b}${beside ? " beside 21:00" : ""} to ${a} | ${how} ${at} | today ${one.today} => ${two.today} => ${night.today} | list ${two.list} | card ${two.card} | told ${told} | counts ${one.adh} => ${two.adh} => ${night.adh} | extra [${one.extra}] => [${two.extra}] | missed [${night.missed}]\n`,
            );
          }
}, 3_500_000);
