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
/** An open dose of a plan on fixed days, changed to one counted from the last dose: one dose is open, and after the take none. */
it("fixed days to counted", async () => {
  const OUT = `${process.cwd()}/journeys-out/W40.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const FEW: boolean = false;
  for (const beside of FEW ? [false] : [false, true])
    for (const days of FEW ? ["WE"] : ["WE", "SU,WE", "TU"])
      for (const every of FEW ? [3, 7] : [1, 3, 7])
        for (const time of FEW
          ? ["08:00", "18:00"]
          : ["07:00", "12:00", "18:00"])
          for (const at of FEW ? ["11:40"] : ["07:10", "11:40", "19:10"])
            for (const how of [
              "nothing",
              "first",
              "second",
              "unnamed",
              "skip",
              "both",
              "both, other way",
            ]) {
              await truncateAllTables(prisma);
              const rest: Plan[] = beside ? [{ key: "B", time: "21:00" }] : [];
              const j = new Journey("P40");
              await j.start("2026-06-28 00:00", [
                A("08:00", { days }),
                ...rest,
              ]);
              await prisma.session.updateMany({
                data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
              });
              const dow = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
              for (const d of [
                "06-28",
                "06-29",
                "06-30",
                "07-01",
                "07-02",
                "07-03",
                "07-04",
                "07-05",
                "07-06",
                "07-07",
              ]) {
                const w = dow[new Date(`2026-${d}T12:00:00Z`).getUTCDay()]!;
                if (
                  days.split(",").includes(w) &&
                  !(days !== "TU" && d > "07-05") &&
                  !(days === "TU" && d === "07-07")
                )
                  await j.take(`2026-${d} 08:00`, { named: `2026-${d} 08:00` });
                if (beside)
                  await j.take(`2026-${d} 21:00`, { named: `2026-${d} 21:00` });
              }
              const s0 = await j.see(`2026-07-08 ${at}`);
              await j.med(
                `2026-07-08 ${at}`,
                { schedules: [A(time, { every }), ...rest].map(wire) },
                "change",
              );
              const t = `2026-07-08 ${at.slice(0, 3)}50`;
              const s1 = await j.see(t);
              const open = (s: any) =>
                s.today
                  .split(" ")
                  .filter(
                    (x: string) =>
                      /:(due|overdue|pending|upcoming)$/.test(x) &&
                      !x.startsWith("21:00"),
                  )
                  .map((x: string) => x.slice(0, 5));
              const o = open(s1);
              const bad: string[] = [];
              if (o.length > 1 && t.slice(11) >= time)
                bad.push(`TWO OPEN ${o}`);
              let s2 = s1;
              if (how !== "nothing") {
                if (!o.length || (/second|both/.test(how) && !o[1])) continue;
                const slot = `2026-07-08 ${/second|other/.test(how) ? o[1] : o[0]}`;
                await j.take(
                  t,
                  how === "unnamed"
                    ? {}
                    : { named: slot, skip: how === "skip" },
                );
                if (how.startsWith("both")) {
                  const row: any = await prisma.medicationIntakeEvent.findFirst(
                    {
                      where: {
                        medicationId: j.id,
                        takenAt: null,
                        deletedAt: null,
                        scheduledFor: j.t(
                          `2026-07-08 ${how === "both" ? o[1] : o[0]}`,
                        ),
                      },
                    },
                  );
                  void row;
                  await j.take(`2026-07-08 ${at.slice(0, 3)}52`, {
                    named: `2026-07-08 ${how === "both" ? o[1] : o[0]}`,
                  });
                }
                s2 = await j.see(`2026-07-08 ${at.slice(0, 3)}55`);
                const [b0, b1] = [s1, s2].map((x) => +x.adh.split("/")[0]!) as [
                  number,
                  number,
                ];
                if (how.startsWith("both") && (b1 - b0 !== 1 || s2.extra))
                  bad.push(`BOTH TAKEN ${b1 - b0}, extra ${s2.extra || "-"}`);
                const left = open(s2);
                if (left.length) bad.push(`STILL OPEN ${left}`);
                if (s2.extra && how !== "unnamed")
                  bad.push(`EXTRA ${s2.extra}`);
              }
              const s3 = await j.see("2026-07-08 22:10");
              if (open(s3).length > 1)
                bad.push(`TWO OPEN AT NIGHT ${open(s3)}`);
              const s4 = await j.see("2026-07-09 09:00");
              if (how !== "nothing" && open(s3).length)
                bad.push(`OPEN AT NIGHT ${open(s3)}`);
              if (how !== "nothing" && every > 1 && open(s4).length)
                bad.push(`OPEN NEXT DAY ${open(s4)}`);
              appendFileSync(
                OUT,
                `${bad.join("+") || "ok"} | ${days} 08:00${beside ? " beside 21:00" : ""} to every ${every} ${time} at ${at} | ${how} | today ${s0.today} => ${s1.today} => ${s2.today} => ${s3.today} => ${s4.today} | list ${s0.list.slice(4)} => ${s1.list.slice(4)} => ${s2.list.slice(4)} => ${s4.list.slice(4)} | sent ${s1.sent || "-"}; ${s3.sent || "-"} | extra ${s2.extra || "-"} | counts ${s0.adh} => ${s2.adh} => ${s4.adh}\n`,
              );
            }
}, 3_500_000);
