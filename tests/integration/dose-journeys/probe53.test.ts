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
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("two changes in a row", async () => {
  const OUT = `${process.cwd()}/journeys-out/X53.txt`;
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
  const olds: Plan[] = [
    { key: "A", every: 7, time: "08:00" },
    { key: "A", every: 14, time: "08:00" },
    { key: "A", days: "WE", time: "08:00" },
  ];
  const firsts: Plan[] = [
    { key: "A", days: "MO", time: "08:00" },
    { key: "A", days: "SU", time: "12:00" },
    { key: "A", every: 10, time: "12:00" },
    { key: "A", days: "WE", time: "20:00" },
  ];
  const lasts: Plan[] = [
    { key: "A", days: "TH", time: "18:00" },
    { key: "A", days: "MO", time: "20:00" },
    { key: "A", every: 7, time: "18:00" },
    { key: "A", every: 3, time: "12:00" },
  ];
  const word = (p: Plan) =>
    `${p.every ? `every ${p.every}` : (p.days ?? "daily")} ${p.time}`;
  const at = (d: string) => Date.parse(`${d.slice(0, 10)}T12:00:00Z`) / 864e5;
  for (const [beside, second] of [
    ["beside daily 06:00", { key: "B", time: "06:00" }],
    ["beside as needed", { key: "B", time: "08:00", prn: true }],
    ["beside every 7 22:00", { key: "B", time: "22:00", every: 7 }],
  ] as [string, Plan][])
    for (const old of olds)
      for (const one of firsts)
        for (const two of lasts)
          for (const state of ["taken before both", "taken between", "open"])
            for (const [t1, t2] of [
              ["2026-07-08 11:40", "2026-07-08 12:30"],
              ["2026-07-08 11:40", "2026-07-09 09:30"],
            ] as const) {
              if (!one.every && !one.days && state === "taken between")
                continue;
              await truncateAllTables(prisma);
              const j = new Journey("Xk");
              await j.start("2026-06-24 00:00", [old, second]);
              await j.take("2026-06-24 08:03", { named: "2026-06-24 08:00" });
              if (old.every !== 14)
                await j.take("2026-07-01 08:03", { named: "2026-07-01 08:00" });
              if (beside === "beside daily 06:00")
                await prisma.medicationIntakeEvent.createMany({
                  data: Array.from({ length: 16 }, (_, d) => {
                    const day =
                      d < 7
                        ? `2026-06-${24 + d}`
                        : `2026-07-${String(d - 6).padStart(2, "0")}`;
                    return {
                      userId: j.userId,
                      medicationId: j.id,
                      scheduledFor: j.t(`${day} 06:00`),
                      takenAt: j.t(`${day} 06:02`),
                      source: "WEB" as const,
                    };
                  }).filter((r) => +r.takenAt < +j.t(t1)),
                });
              if (beside === "beside every 7 22:00")
                for (const d of ["06-24", "07-01"])
                  await j.take(`2026-${d} 22:03`, { named: `2026-${d} 22:00` });
              if (state === "taken before both")
                await j.take("2026-07-08 08:10", { named: "2026-07-08 08:00" });
              await change(j, t1, [wire(one), wire(second)]);
              if (state === "taken between") {
                // By the name this line's dose has now: open still, or its first date.
                const now = await j.see("2026-07-08 12:00");
                const names = [
                  ...now.list.matchAll(/(\d\d-\d\d \d\d:\d\d)/g),
                ].map((m) => m[1]!);
                const first = names[0] ?? "";
                const date =
                  one.days === "MO"
                    ? "07-13 08:00"
                    : one.days === "SU"
                      ? "07-12 12:00"
                      : one.days === "WE"
                        ? "07-08 20:00"
                        : "07-08 12:00";
                await j.take("2026-07-08 12:05", {
                  named: `2026-${first && !first.endsWith(String(second.time)) ? first : date}`,
                });
              }
              await change(j, t2, [wire(two), wire(second)]);
              const seen = await j.see(t2.slice(0, 14) + "50");
              let due = "";
              let list = seen.list;
              // Walk on, the other line's doses are answered, until the list names a dose of the changed line.
              for (let hop = 0; hop < 12; hop++) {
                const next = /(\d\d-\d\d) (\d\d:\d\d)/.exec(list);
                if (!next) break;
                const time = next[2]!;
                if (time !== second.time || second.prn) {
                  due = `2026-${next[1]}`;
                  break;
                }
                const then = `2026-${next[1]} ${time}`;
                const now =
                  +j.t(then) > Date.now()
                    ? then
                    : j.f(new Date()).replace(/^/, "2026-");
                await j.take(now, { named: then });
                list = (await j.see(now)).list;
              }
              const apart = due ? at(due) - at("2026-07-08") : 99;
              // Open: due at the latest on the first date of the last plan.
              const day = new Date(`${t2.slice(0, 10)}T12:00:00Z`);
              let first = 0;
              if (two.days)
                while (
                  ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
                    (day.getUTCDay() + first) % 7
                  ] !== two.days
                )
                  first++;
              const verdict =
                state === "open"
                  ? due && at(due) <= at(t2) + first
                    ? "ok"
                    : "OPEN DOSE GONE"
                  : apart * 2 < (two.every === 3 ? 3 : 7)
                    ? `TOO SOON ${apart} DAYS`
                    : apart > 11
                      ? `LATE ${apart} DAYS`
                      : "ok";
              say(
                `${verdict} | ${word(old)} ${beside} | ${state} | ${t1.slice(5)} ${word(one)} | ${t2.slice(5)} ${word(two)} | list ${seen.list.slice(4)} then ${list.slice(4)} | today ${seen.today}`,
              );
            }
}, 3_500_000);
