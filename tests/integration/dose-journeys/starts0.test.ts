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
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("starts that are not clean", async () => {
  const PART = 0 as number;
  const OUT = `${process.cwd()}/journeys-out/S55-${PART}-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const say = (x: string) => appendFileSync(OUT, x + "\n");
  let n = 0;
  const day = (d: number) =>
    new Date(Date.parse("2026-07-01T12:00:00Z") + d * 864e5)
      .toISOString()
      .slice(0, 10);
  const A = (every: number): Plan => ({ key: "A", every, time: "12:00" });
  const daily = (time: string): Plan => ({ key: "B", time });
  const sets: [string, number, Plan, Plan | null, number][] = [
    ["every 3", 3, A(3), null, 0],
    ["every 3 + daily 00:30", 3, A(3), daily("00:30"), 1],
    ["every 3 + daily 20:00", 3, A(3), daily("20:00"), 1],
    [
      "every 2 + every 7 20:00",
      2,
      A(2),
      { key: "B", every: 7, time: "20:00" },
      7,
    ],
    ["every 7", 7, A(7), null, 0],
    ["every 7 + daily 08:00", 7, A(7), daily("08:00"), 1],
    [
      "every 7 + every 7 20:00",
      7,
      A(7),
      { key: "B", every: 7, time: "20:00" },
      7,
    ],
    ["every 7 + as needed", 7, A(7), { key: "B", time: "09:00", prn: true }, 0],
    ["WE", 7, { key: "A", days: "WE", time: "12:00" }, null, 0],
    [
      "WE + daily 08:00",
      7,
      { key: "A", days: "WE", time: "12:00" },
      daily("08:00"),
      1,
    ],
    ["daily", 1, { key: "A", time: "12:00" }, null, 0],
    [
      "daily + every 3 20:00",
      1,
      { key: "A", time: "12:00" },
      { key: "B", every: 3, time: "20:00" },
      3,
    ],
  ];
  const starts = [
    "clean",
    "first missed",
    "three missed",
    "skipped before",
    "entered afterwards",
    "entered afterwards, first missing",
    "weeks unused",
    "extra before, first missed",
    "extra before, first taken",
  ];
  for (const [i, [name, every, one, second, step]] of sets.entries())
    if (i % 4 === PART)
      for (const start of starts)
        for (const others of second && !second.prn && start !== "weeks unused"
          ? ["others taken", "others missed"]
          : ["others missed"])
          for (const way of [
            "by its day",
            "no name",
            "as the list names it",
            "pinned",
          ])
            for (const late of [0, 90]) {
              const k = {
                clean: 2,
                "first missed": 1,
                "three missed": 3,
                "skipped before": 2,
                "entered afterwards": 2,
                "entered afterwards, first missing": 1,
                "weeks unused": Math.ceil(28 / every),
                "extra before, first missed": 1,
                "extra before, first taken": 1,
              }[start]!;
              const d = k * every;
              const on = `${day(d)} ${late ? "13:30" : "12:02"}`;
              const next = `${day(d + every)} 12:00`;
              const isRetro = start.startsWith("entered");
              const j = new Journey(`s55-${PART}`);
              await j.start(
                `${day(0)} 00:00`,
                [one, ...(second ? [second] : [])],
                isRetro ? { createdAt: j.t(on) } : {},
              );
              await prisma.session.updateMany({
                data: { expiresAt: new Date(+j.t("2026-12-01 00:00")) },
              });
              const at = (x: string) => +j.t(x);
              const send = async (
                when: string,
                body: Record<string, unknown>,
                route: "bulk" | "page",
              ) => {
                vi.setSystemTime(j.t(when));
                if (route === "bulk") {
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
                            idempotencyKey: `s55-${++n}`,
                            ...body,
                          },
                        ],
                      },
                    } as any,
                  );
                  const e = r.data?.entries?.[0];
                  return {
                    status:
                      r.status > 299
                        ? r.status
                        : e?.status === "skipped"
                          ? 422
                          : 200,
                    text: JSON.stringify(e ?? r).slice(0, 120),
                  };
                }
                const r: any = await callRoute(
                  intakePOST as any,
                  {
                    method: "POST",
                    route: "/api/medications/{id}/intake",
                    params: { id: j.id },
                    auth: j.auth,
                    body,
                  } as any,
                );
                return {
                  status: r.status as number,
                  text: JSON.stringify(
                    r.error ?? r.data?.scheduledFor ?? "",
                  ).slice(0, 120),
                };
              };
              const past: [string, string, boolean][] = []; // slot, kind, entered by name
              if (start === "clean" || start === "entered afterwards")
                for (let x = 0; x < k; x++)
                  past.push([`${day(x * every)} 12:00`, "taken", true]);
              if (start === "skipped before")
                past.push(
                  [`${day(0)} 12:00`, "taken", true],
                  [`${day(every)} 12:00`, "skipped", true],
                );
              if (start.startsWith("extra"))
                past.push([`${day(0)} 09:10`, "extra", false]);
              if (start === "extra before, first taken")
                past.push([`${day(0)} 12:00`, "taken", true]);
              if (others === "others taken")
                for (let x = 0; x <= d; x += step)
                  if (at(`${day(x)} ${second!.time}`) < at(on))
                    past.push([`${day(x)} ${second!.time}`, "taken", true]);
              past.sort((a, b) => at(a[0]) - at(b[0]));
              let setup = "";
              for (const [slot, kind, named] of past) {
                const then = new Date(at(slot) + 60_000);
                const r = await send(
                  isRetro ? on : `2026-${j.f(then)}`,
                  {
                    skipped: kind === "skipped",
                    ...(kind !== "skipped" && { takenAt: then.toISOString() }),
                    ...(named && { scheduledFor: j.t(slot).toISOString() }),
                    ...(kind === "extra" && { extraDose: true }),
                  },
                  kind === "extra" ? "page" : "bulk",
                );
                if (r.status > 299)
                  setup += ` ${kind} ${slot.slice(5)} ${r.status}`;
              }
              const count = () =>
                prisma.medicationIntakeEvent.count({
                  where: {
                    medicationId: j.id,
                    deletedAt: null,
                    takenAt: { not: null },
                    skipped: false,
                  },
                });
              const before = await j.see(on);
              const had = await count();
              const slotA = `${day(d)} 12:00`;
              const shown = /(\d\d-\d\d) 12:00/.exec(before.list)?.[1];
              const offered = shown ? `2026-${shown} 12:00` : slotA;
              const bodyOf = () => ({
                skipped: false,
                takenAt: new Date().toISOString(),
                ...(way === "by its day" && {
                  scheduledFor: j.t(slotA).toISOString(),
                }),
                ...(way === "as the list names it" && {
                  scheduledFor: j.t(offered).toISOString(),
                }),
                ...(way === "pinned" && {
                  forceSlotInstant: j.t(offered).toISOString(),
                }),
              });
              vi.setSystemTime(j.t(on));
              const first = await send(
                on,
                bodyOf(),
                way === "by its day" ? "bulk" : "page",
              );
              const once = await count();
              const again = new Date(at(on) + 25_000);
              vi.setSystemTime(again);
              const second2 =
                way === "by its day"
                  ? await callRoute(
                      bulkPOST as any,
                      {
                        method: "POST",
                        route: "/api/medications/intake/bulk",
                        auth: j.auth,
                        body: {
                          entries: [
                            {
                              medicationId: j.id,
                              idempotencyKey: `s55-${++n}`,
                              ...bodyOf(),
                            },
                          ],
                        },
                      } as any,
                    )
                  : await callRoute(
                      intakePOST as any,
                      {
                        method: "POST",
                        route: "/api/medications/{id}/intake",
                        params: { id: j.id },
                        auth: j.auth,
                        body: bodyOf(),
                      } as any,
                    );
              void second2;
              const twice = await count();
              const faults: string[] = [];
              const notes: string[] = [];
              const isB = (x: { list: string; today: string }) =>
                !!second &&
                !second.prn &&
                ((x.list.endsWith(second.time) &&
                  at(`2026-${x.list.slice(4)}`) <= at(on)) ||
                  new RegExp(`${second.time}:(due|overdue)`).test(x.today));
              if (setup) faults.push("REFUSED BEFORE");
              if (first.status > 299) faults.push("REFUSED");
              if (first.status <= 299 && once === had)
                faults.push("NOT STORED");
              if (twice - had > 1) faults.push("STORED TWICE");
              const moments = [
                `2026-${j.f(new Date(at(on) + 600_000))}`,
                `${day(d)} 23:30`,
                ...(every > 1 ? [`${day(d + every - 1)} 12:30`] : []),
                `${next.slice(0, 11)}13:05`,
              ];
              for (const [m, when] of moments.entries()) {
                const s = await j.see(when);
                const isLast = m === moments.length - 1;
                const named = [
                  s.list,
                  s.card,
                  ...((s as any).sent ?? "")
                    .split(" roll")
                    .map((x: string) => x),
                ]
                  .join(" | ")
                  .matchAll(/(\d\d-\d\d) 12:00/g);
                const mine = [...named]
                  .map((x) => `2026-${x[1]} 12:00`)
                  .filter(
                    (x) =>
                      !(
                        s.card.startsWith(x.slice(5)) &&
                        /taken|skipped/.test(s.card) &&
                        !s.list.includes(x.slice(5)) &&
                        !((s as any).sent ?? "").includes(x.slice(5))
                      ),
                  );
                if (
                  mine.some((x) => at(x) <= at(slotA)) ||
                  (when.startsWith(day(d)) &&
                    /12:00:(due|overdue|pending|missed)/.test(s.today))
                )
                  faults.push("ASKED TWICE");
                if (mine.some((x) => at(x) > at(slotA) && x !== next))
                  faults.push("WRONG DATE");
                if (
                  isLast &&
                  !/12:00:(due|overdue)/.test(s.today) &&
                  !s.list.includes(next.slice(5))
                )
                  faults.push("LOST SILENTLY");
                if (m === 0 && isB(before) && !isB(s))
                  faults.push("OTHER DOSE LOST");
                notes.push(
                  `${when.slice(5)} list ${s.list.slice(4)} card ${s.card} today ${s.today} sent ${(s as any).sent}`,
                );
              }
              const verdict =
                [
                  "REFUSED BEFORE",
                  "REFUSED",
                  "NOT STORED",
                  "STORED TWICE",
                  "ASKED TWICE",
                  "LOST SILENTLY",
                  "OTHER DOSE LOST",
                  "WRONG DATE",
                ]
                  .filter((x) => faults.includes(x))
                  .join("+") || "ok";
              say(
                `${verdict} | ${name} | ${start}, ${others} | ${way} ${on.slice(5)} | wanted ${next.slice(5)} | ${first.status} ${first.text}${setup} | before ${before.list.slice(4)} today ${before.today} | ${notes.join(" || ")}`,
              );
            }
}, 9_000_000);
