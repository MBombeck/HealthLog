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
/** A dose counted from the last one, open or skipped for 0 to 3 days, and the plan goes over to fixed days. The person then follows the list: never two doses on one day, no day of the new plan without one. */
it("an open dose goes over to fixed days", async () => {
  const OUT = `${process.cwd()}/journeys-out/O31.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  for (const beside of [false, true])
    for (const every of [2, 7])
      for (const how of ["open", "skipped"])
        for (const offset of [0, 1, 3])
          for (const at of ["11:40", "19:30"])
            for (const [name, after] of [
              ["daily 08", A("08:00")],
              ["daily 18", A("18:00")],
              ["daily 20", A("20:00")],
              ["WE 18", A("18:00", { days: "WE" })],
              ["TH 08", A("08:00", { days: "TH" })],
              ["FR 20", A("20:00", { days: "FR" })],
            ] as [string, Plan][])
              for (const wait of ["at once", "next day"]) {
                if (every === 2 && offset === 3) continue;
                if (beside && (every === 2 || at === "19:30")) continue;
                if (how === "skipped" && offset > 0) continue;
                await truncateAllTables(prisma);
                const rest: Plan[] = beside
                  ? [{ key: "B", time: "21:00" }]
                  : [];
                const j = new Journey("P31");
                await j.start("2026-07-01 00:00", [
                  A("08:00", { every }),
                  ...rest,
                ]);
                await prisma.session.updateMany({
                  data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
                });
                for (let d = 1; d < 8; d++) {
                  if (every === 7 ? d === 1 : d % 2 === 0)
                    await j.take(`2026-07-0${d} 08:00`, {
                      named: `2026-07-0${d} 08:00`,
                    });
                  if (beside)
                    await j.take(`2026-07-0${d} 21:00`, {
                      named: `2026-07-0${d} 21:00`,
                    });
                }
                const D = (n: number) =>
                  `2026-07-${String(8 + n).padStart(2, "0")}`;
                if (how === "skipped")
                  await j.take(`${D(0)} 08:02`, {
                    named: `${D(0)} 08:00`,
                    skip: true,
                  });
                if (beside)
                  for (let n = 0; n < offset; n++)
                    await j.take(`${D(n)} 21:00`, { named: `${D(n)} 21:00` });
                const s0 = await j.see(`${D(offset)} 11:30`);
                await j.med(
                  `${D(offset)} ${at}`,
                  {
                    schedules: [A("x"), ...rest].map((_, i) =>
                      wire(i === 0 ? after : rest[0]!),
                    ),
                  },
                  name,
                );
                const bad = new Set<string>();
                const took: string[] = [];
                const seen: string[] = [];
                const reminded: string[] = [];
                for (let n = offset; n < offset + 9; n++)
                  for (const t of [
                    "08:05",
                    "11:45",
                    "15:00",
                    "16:30",
                    "18:05",
                    "20:05",
                    "21:05",
                    "23:00",
                  ]) {
                    if (n === offset && t <= at) continue;
                    const now = `${D(n)} ${t}`;
                    const s = await j.see(now);
                    const open = (s.today ?? "")
                      .split(" ")
                      .filter(
                        (x: string) =>
                          x &&
                          !x.startsWith("21:00") &&
                          /:(pending|due|overdue)$/.test(x),
                      );
                    if (n < offset + 2)
                      seen.push(
                        `${now.slice(5)} ${s.today || "-"} (${s.list.slice(4)})`,
                      );
                    if (open.length > 1)
                      bad.add(`TWO OPEN ${now.slice(5, 10)}`);
                    for (const x of (s.sent ?? "")
                      .split(" ")
                      .filter((y: string) => y && !y.includes("21:00"))) {
                      reminded.push(x.split("@")[1]!);
                    }
                    if (wait === "next day" && n === offset) continue;
                    for (let k = 0; k < 3; k++) {
                      const l = k === 0 ? s : await j.see(now);
                      const due = l.list.slice(4);
                      if (
                        !/^\d\d-/.test(due) ||
                        +j.t(`2026-${due}`) > +j.t(now)
                      )
                        break;
                      await j.take(now, { named: `2026-${due}` });
                      if (!due.endsWith("21:00"))
                        took.push(`${now.slice(5)} for ${due}`);
                      if (k === 2) bad.add("LIST DOES NOT LET GO");
                    }
                  }
                const days = took.map((x) => x.slice(0, 5));
                const when = took.map((x) => +j.t(`2026-${x.slice(0, 11)}`));
                when.forEach((x, i) => {
                  if (i > 0 && x - when[i - 1]! < 4 * 36e5)
                    bad.add(
                      `TWO WITHIN ${(x - when[i - 1]!) / 36e5} H ${days[i]}`,
                    );
                });
                for (let n = offset + 1; n < offset + 9; n++) {
                  const wd = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
                    new Date(`${D(n)}T12:00:00Z`).getUTCDay()
                  ]!;
                  if (
                    (!after.days || after.days === wd) &&
                    !days.includes(D(n).slice(5))
                  )
                    bad.add(`NONE ${D(n).slice(5)}`);
                }
                appendFileSync(
                  OUT,
                  `${[...bad].join("+") || "ok"} | every ${every}${beside ? " beside 21:00" : ""} to ${name} | ${how} | changed ${D(offset).slice(5)} ${at} | takes ${wait} | before ${s0.today || "-"} (${s0.list.slice(4)}) | after ${seen.slice(0, 9).join("; ")} | took ${took.join(", ")} | reminded ${[...new Set(reminded)].slice(0, 6).join(", ")}\n`,
                );
              }
}, 3_000_000);
