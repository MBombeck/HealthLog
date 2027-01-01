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
/** A dose taken before a plan change and entered after it ends like the same dose entered before the change, on every surface, for the next days. */
it("entered late, before or after the change", async () => {
  const OUT = `${process.cwd()}/journeys-out/E32.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const D = (n: number) => `2026-07-${String(8 + n).padStart(2, "0")}`;
  const plans: [string, Plan][] = [
    ["daily 08", A("08:00")],
    ["WE 08", A("08:00", { days: "WE" })],
    ["every 2", A("08:00", { every: 2 })],
    ["every 7", A("08:00", { every: 7 })],
  ];
  const next: [string, Plan][] = [
    ["daily 08", A("08:00")],
    ["daily 18", A("18:00")],
    ["daily 07", A("07:00")],
    ["WE 08", A("08:00", { days: "WE" })],
    ["TH 08", A("08:00", { days: "TH" })],
    ["every 3", A("08:00", { every: 3 })],
    ["every 7 18", A("18:00", { every: 7 })],
  ];
  for (const beside of [false, true])
    for (const [b, before] of plans)
      for (const [a, after] of next)
        for (const gap of [0, 1])
          for (const taken of ["08:02", "10:30"])
            for (const how of ["named", "unnamed"]) {
              if (a === b || (beside && (gap === 1 || taken === "10:30")))
                continue;
              const rest: Plan[] = beside ? [{ key: "B", time: "21:00" }] : [];
              const runs: string[][] = [];
              const rows: string[] = [];
              const answers: string[] = [];
              for (const order of ["before", "after"]) {
                await truncateAllTables(prisma);
                const j = new Journey("P32");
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
                await j.see(`${D(0)} 12:00`);
                const enter = (when: string) =>
                  j.take(when, {
                    taken: `${D(0)} ${taken}`,
                    ...(how === "named" && { named: `${D(0)} 08:00` }),
                  });
                if (order === "before") await enter(`${D(gap)} 12:38`);
                await j.med(
                  `${D(gap)} 12:40`,
                  { schedules: [after, ...rest].map(wire) },
                  a,
                );
                await j.see(`${D(gap)} 12:41`);
                if (order === "after") await enter(`${D(gap)} 12:42`);
                answers.push(
                  String(j.log.filter((x: string) => / TAKE /.test(x)).at(-1))
                    .replace(/^.*-> /, "")
                    .slice(0, 110),
                );
                const seen: string[] = [];
                for (const t of [
                  `${D(gap)} 12:45`,
                  `${D(gap)} 18:10`,
                  `${D(gap)} 23:00`,
                  `${D(gap + 1)} 08:30`,
                  `${D(gap + 2)} 08:30`,
                  `${D(gap + 7)} 08:30`,
                ]) {
                  const s = await j.see(t);
                  seen.push(
                    `${t.slice(5)} list ${s.list.slice(4)} card ${s.card} today ${s.today || "-"} taken ${s.adh.split("/")[0]} missed ${s.missed || "-"} extra ${s.extra || "-"} sent ${s.sent || "-"}`,
                  );
                }
                runs.push(seen);
                rows.push(
                  (
                    await prisma.medicationIntakeEvent.findMany({
                      where: {
                        deletedAt: null,
                        takenAt: { gte: j.t(`${D(0)} 00:00`) },
                      },
                    })
                  )
                    .map((r) => `${j.f(r.scheduledFor)}<-${j.f(r.takenAt)}`)
                    .join(" "),
                );
              }
              const at = runs[0]!.findIndex((x, i) => x !== runs[1]![i]);
              const strip = (x: string) => x.replace(/ sent .*$/, "");
              const odd = runs.flat().filter((x) => {
                const m = /list (\S+ \S+) card (\S+ \S+):(taken|skipped)/.exec(
                  x,
                );
                return m && m[1] === m[2];
              });
              const real = runs[0]!.findIndex(
                (x, i) => strip(x) !== strip(runs[1]![i]!),
              );
              appendFileSync(
                OUT,
                `${odd.length ? `CARD SAYS TAKEN (${odd[0]!.slice(0, 90)}) ` : ""}${real >= 0 ? "DIFFERS" : at >= 0 ? "SENT DIFFERS" : "ok"} | ${b}${beside ? " beside 21:00" : ""} to ${a} | taken ${taken} ${how} | ${gap} days later | rows ${rows.join(" / ")} | answers ${answers.join(" / ")}${at >= 0 ? ` | entered before: ${runs[0]![real >= 0 ? real : at]} | entered after: ${runs[1]![real >= 0 ? real : at]}` : ""}\n`,
              );
            }
}, 3_000_000);
