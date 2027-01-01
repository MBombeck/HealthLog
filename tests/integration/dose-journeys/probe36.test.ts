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
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const A = (time: string, o: Partial<Plan> = {}): Plan =>
  ({ key: "A", time, ...o }) as Plan;
/** The old dose is still offered after the change and is taken then: it is taken on Today and in the counts, no extra dose. */
it("the offered old dose, taken after the change", async () => {
  const OUT = `${process.cwd()}/journeys-out/T36.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const from: [string, Plan][] = [
    ["every 2 08", A("08:00", { every: 2 })],
    ["every 7 08", A("08:00", { every: 7 })],
    ["WE 08", A("08:00", { days: "WE" })],
    ["daily 08", A("08:00")],
  ];
  const to: [string, Plan][] = [
    ["daily 08", A("08:00")],
    ["daily 07", A("07:00")],
    ["daily 18", A("18:00")],
    ["WE 08", A("08:00", { days: "WE" })],
    ["FR 08", A("08:00", { days: "FR" })],
    ["every 3 08", A("08:00", { every: 3 })],
  ];
  for (const beside of [false, true])
    for (const [b, before] of from)
      for (const [a, after] of to)
        for (const at of ["11:40", "19:30"])
          for (const wait of [25, 120])
            for (const how of ["named", "unnamed", "skipped"]) {
              if (
                a === b ||
                (b === "daily 08" && at === "19:30") ||
                (beside && (at === "19:30" || wait === 120))
              )
                continue;
              await truncateAllTables(prisma);
              const rest: Plan[] = beside ? [{ key: "B", time: "21:00" }] : [];
              const j = new Journey("P36");
              await j.start("2026-07-01 00:00", [before, ...rest]);
              await prisma.session.updateMany({
                data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
              });
              for (let d = 1; d < 8; d++) {
                if (
                  before.every === 7 || before.days
                    ? d === 1
                    : before.every === 2
                      ? d % 2 === 0
                      : true
                )
                  await j.take(`2026-07-0${d} 08:00`, {
                    named: `2026-07-0${d} 08:00`,
                  });
                if (beside)
                  await j.take(`2026-07-0${d} 21:00`, {
                    named: `2026-07-0${d} 21:00`,
                  });
              }
              await j.see("2026-07-08 11:35");
              await j.med(
                `2026-07-08 ${at}`,
                { schedules: [after, ...rest].map(wire) },
                a,
              );
              const when = new Date(+j.t(`2026-07-08 ${at}`) + wait * 6e4)
                .toLocaleString("sv-SE", { timeZone: j.tz })
                .slice(0, 16);
              const s0 = await j.see(when);
              const due = s0.list.slice(4);
              if (!/^07-08/.test(due) || due.slice(6) > when.slice(11)) {
                appendFileSync(
                  OUT,
                  `nothing offered | ${b} to ${a} at ${at} | list ${s0.list}\n`,
                );
                continue;
              }
              await j.take(
                when,
                how === "skipped"
                  ? { named: `2026-${due}`, skip: true }
                  : how === "named"
                    ? { named: `2026-${due}` }
                    : {},
              );
              const s1 = await j.see(when.slice(0, 15) + "9");
              const s2 = await j.see("2026-07-09 06:00");
              const [x, y, z] = [s0, s1, s2].map((s) =>
                s.adh.split("/").map(Number),
              ) as [number[], number[], number[]];
              const bad: string[] = [];
              const k = how === "skipped" ? 2 : 0;
              if (y[k] !== x[k]! + 1) bad.push(`COUNTS ${s0.adh} TO ${s1.adh}`);
              if (z[k] !== x[k]! + 1) bad.push(`NEXT DAY ${s2.adh}`);
              if (y[1]! > x[1]! || z[1]! > x[1]! + (beside ? 1 : 0))
                bad.push("MISSED");
              if (s1.extra || s2.extra)
                bad.push(`EXTRA ${s1.extra || s2.extra}`);
              if (s1.list.endsWith(due)) bad.push("LIST ASKS");
              if (
                !new RegExp(how === "skipped" ? "skipped" : "taken").test(
                  s1.today,
                )
              )
                bad.push("TODAY DOES NOT SAY IT");
              if (/07-08 \S+:(due|overdue)/.test(s1.card) && !beside)
                bad.push("CARD ASKS");
              appendFileSync(
                OUT,
                `${bad.join("+") || "ok"} | ${b}${beside ? " beside 21:00" : ""} to ${a} at ${at} | ${how} after ${wait} min, offered ${due} | counts ${s0.adh} => ${s1.adh} => ${s2.adh} | today ${s0.today} => ${s1.today} | list ${s1.list} | card ${s1.card} | extra ${s1.extra || "-"} | missed ${s2.missed || "-"}\n`,
              );
            }
}, 3_000_000);
