import { afterEach, beforeEach, it, vi } from "vitest";
const all = vi.hoisted(() => [] as any[]);
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(async (p: any) => {
    all.push(p);
    return { dispatched: true, channelsAttempted: 1, channelsSucceeded: 1 };
  }),
}));
import { appendFileSync, writeFileSync } from "node:fs";
import { getPrismaClient, truncateAllTables } from "../setup";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const A = (time: string, o: Partial<Plan> = {}): Plan =>
  ({ key: "A", time, ...o }) as Plan;
/** Nobody answers; the worker runs every 15 minutes: every message, every missed row, per dose, round the clock. */
it("doses round midnight", async () => {
  const OUT = `${process.cwd()}/journeys-out/N37.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const kinds: [string, Partial<Plan>][] = [
    ["daily", {}],
    ["WE", { days: "WE" }],
    ["every 1", { every: 1 }],
    ["every 2", { every: 2 }],
  ];
  const besides: [string, Plan[]][] = [
    ["alone", []],
    ["with daily 08:00", [{ key: "B", time: "08:00" } as Plan]],
    ["with every 7 09:00", [{ key: "C", time: "09:00", every: 7 } as Plan]],
  ];
  for (const [kind, o] of kinds)
    for (const [beside, rest] of besides)
      for (const time of [
        "19:45",
        "20:00",
        "20:15",
        "21:00",
        "22:00",
        "22:45",
        "23:00",
        "23:15",
        "23:30",
        "23:45",
        "00:00",
        "00:15",
        "03:00",
        "12:00",
      ]) {
        if (
          kind !== "daily" &&
          !["21:00", "23:00", "23:45", "00:15"].includes(time)
        )
          continue;
        await truncateAllTables(prisma);
        all.length = 0;
        const j = new Journey("P37");
        await j.start("2026-07-07 00:01", [A(time, o), ...rest]);
        for (
          let t = +j.t("2026-07-07 12:10");
          t < +j.t("2026-07-10 12:10");
          t += 15 * 6e4
        ) {
          vi.setSystemTime(new Date(t));
          await (handleReminderCheck as any)([]);
          if (
            new Date(t).getUTCHours() === 1 &&
            new Date(t).getUTCMinutes() < 15
          )
            await j.see(
              new Date(t)
                .toLocaleString("sv-SE", { timeZone: j.tz })
                .slice(0, 16),
            );
        }
        const by = new Map<string, string[]>();
        const calls = all.slice();
        for (const p of calls) {
          const k = j.f(p.metadata.scheduledAt);
          by.set(k, [...(by.get(k) ?? []), p.metadata.phase]);
        }
        const rows = await prisma.medicationIntakeEvent.findMany({
          where: { medicationId: j.id },
          orderBy: { scheduledFor: "asc" },
        });
        const bad: string[] = [];
        if (kind === "daily")
          for (const d of ["07-07", "07-08", "07-09"]) {
            const at = +j.t(`2026-${d} ${time}`);
            if (
              at < +j.t("2026-07-07 12:30") ||
              at + 4.5 * 36e5 > +j.t("2026-07-10 12:10")
            )
              continue;
            const day = (x: number) =>
              new Date(x).toLocaleDateString("sv-SE", { timeZone: j.tz });
            const quiet =
              day(at + 36e5) === day(at) && day(at + 4 * 36e5) !== day(at);
            const said = by.get(`${d} ${time}`) ?? [];
            if (!said.includes("GREEN") && !said.includes("YELLOW"))
              bad.push(`NOT ANNOUNCED ${d}`);
            if (!quiet && !said.includes("RED"))
              bad.push(`NOT CALLED MISSED ${d}`);
            if (!quiet && !rows.some((r: any) => +r.scheduledFor === at))
              bad.push(`NO ENTRY ${d}`);
          }
        const s = await j.see("2026-07-10 12:20");
        appendFileSync(
          OUT,
          `${bad.join("+") || "ok"} | ${kind} ${time} ${beside} | ${[...by].map(([k, v]) => `${k} ${v.join(",")}`).join("; ")} | entries ${rows.map((r: any) => `${j.f(r.scheduledFor)}${r.takenAt ? "t" : r.autoMissed ? "m" : ""}`).join(", ")} | missed ${s.missed} | counts ${s.adh}\n`,
        );
      }
}, 3_000_000);
