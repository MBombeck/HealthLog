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
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("the first doses missed, then taken", async () => {
  const OUT = `${process.cwd()}/journeys-out/X54.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const say = (x: string) => appendFileSync(OUT, x + "\n");
  let n = 0;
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
  const day = (d: number) =>
    new Date(Date.parse("2026-07-01T12:00:00Z") + d * 864e5)
      .toISOString()
      .slice(0, 10);
  const asides: [string, Plan | null][] = [
    ["alone", null],
    ["beside daily 00:30", { key: "B", time: "00:30" }],
    ["beside daily 20:00", { key: "B", time: "20:00" }],
    ["beside as needed", { key: "B", time: "09:00", prn: true }],
    ["beside every 7 20:00", { key: "B", time: "20:00", every: 7 }],
  ];
  for (const every of [2, 3, 7])
    for (const [aside, second] of asides)
      for (const entered of ["day by day", "all on the last day"])
        for (const missed of [1, 2])
          for (const [way, off] of [
            ["by name", 0],
            ["no name", 0],
            ["no name", 90],
            ["by name", 1440],
          ] as [string, number][])
            for (const at of [
              "a day before",
              "30 min before",
              "an hour after",
            ]) {
              const time = "12:00";
              const taken = missed * every;
              const late = Math.floor(off / 1440);
              const j = new Journey(`x54-${++n % 4}`);
              const on = `${day(taken + late)} ${off === 90 ? "13:30" : time}`;
              const next = `${day(taken + late + every)} ${time}`;
              const now =
                at === "a day before"
                  ? `${day(taken + late + every - 1)} 12:30`
                  : at === "30 min before"
                    ? `${next.slice(0, 11)}11:30`
                    : `${next.slice(0, 11)}13:00`;
              const isRetro = entered !== "day by day";
              await j.start(
                `${day(0)} 00:00`,
                [{ key: "A", every, time }, ...(second ? [second] : [])],
                isRetro ? { createdAt: j.t(now) } : {},
              );
              const enter = isRetro ? now : on;
              vi.setSystemTime(j.t(enter));
              const body = {
                medicationId: j.id,
                idempotencyKey: `v54-${++n}`,
                skipped: false,
                takenAt: j.t(on).toISOString(),
                ...(way === "by name" && {
                  scheduledFor: j.t(`${day(taken)} ${time}`).toISOString(),
                }),
              };
              const r: any = await callRoute(
                bulkPOST as any,
                {
                  method: "POST",
                  route: "/api/medications/intake/bulk",
                  auth: j.auth,
                  body: { entries: [body] },
                } as any,
              );
              const got = r.data?.entries?.[0] ?? r;
              const s = await j.see(now);
              const list = s.list.slice(4);
              const min = (x: string) => +j.t(`2026-${x}`);
              const since = +j.t(on);
              const mine = [
                ...`${list} | ${s.card} | ${(s as any).sent ?? ""}`.matchAll(
                  /(\d\d-\d\d) (\d\d:\d\d)/g,
                ),
              ]
                .filter((m) => m[2] === time)
                .map((m) => `${m[1]} ${m[2]}`);
              const old = mine.filter(
                (x) =>
                  min(x) < since && min(x) < +j.t(`${day(taken)} ${time}`) + 1,
              );
              const wrong = mine.filter(
                (x) => min(x) > since && x !== next.slice(5),
              );
              const isToday = at !== "a day before";
              const shown =
                s.today.includes(`${time}:`) &&
                !/12:00:(taken|missed|skipped)/.test(s.today);
              const verdict =
                r.status > 299
                  ? "REFUSED"
                  : old.length
                    ? "OLD DOSE ASKED"
                    : wrong.length
                      ? "OTHER DATE"
                      : isToday && !shown
                        ? "TODAY WITHOUT IT"
                        : "ok";
              say(
                `${verdict} | every ${every} ${time} ${aside} | ${entered} | ${missed} missed | ${way} ${on.slice(5)} | ${at} | wanted ${next.slice(5)} | slot ${got.slotInstant ?? "-"} | list ${list} | card ${s.card} | today ${s.today} | sent ${JSON.stringify((s as any).sent ?? "")}`,
              );
            }
}, 9_000_000);
