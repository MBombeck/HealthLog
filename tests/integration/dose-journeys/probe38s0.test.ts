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
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** One dose, named by its slot, from two devices: the second arrives later. It is one dose, and the second device is told so. */
it("the same dose from two devices", async () => {
  const SHARD: number = 0;
  const FEW: boolean = false;
  const OUT = `${process.cwd()}/journeys-out/D38${SHARD < 0 ? "" : `-${SHARD}`}.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const H = 36e5;
  let n = 0;
  const P = (o: Partial<Plan> = {}): Plan =>
    ({ key: "A", time: "14:00", ...o }) as Plan;
  const B = (time: string, o: Partial<Plan> = {}): Plan =>
    ({ key: "B", time, ...o }) as Plan;
  const sets: [string, Plan[], number][] = [
    ["every 3", [P({ every: 3 })], 3],
    ["every 1", [P({ every: 1 })], 1],
    ["every 2", [P({ every: 2 })], 2],
    ["every 7", [P({ every: 7 })], 7],
    ["daily", [P()], 1],
    ["daily 14+22", [P({ time: ["14:00", "22:00"] })], 1],
    ["WE", [P({ days: "WE" })], 7],
    ["every 3 and daily 21", [P({ every: 3 }), B("21:00")], 3],
    ["every 7 and daily 08", [P({ every: 7 }), B("08:00")], 7],
    ["every 7 and every 7 20", [P({ every: 7 }), B("20:00", { every: 7 })], 7],
    [
      "every 3 and as needed",
      [P({ every: 3 }), { key: "N", time: "09:00", prn: true } as Plan],
      3,
    ],
    ["daily and every 7 09", [P(), B("09:00", { every: 7 })], 1],
  ];
  const ways = [
    "row",
    "page",
    "page pin",
    "bulk",
    "bulk pin",
    "phone",
  ] as const;
  const slotText = "2026-07-08 14:00";
  let m = 0;
  for (const before of ["taken", "skipped", "open"] as const)
    for (const [name, plans, days] of sets)
      for (const early of FEW ? [40, 200] : [0, 40, 120, 200, 360])
        for (const first of ["row", "page", "bulk", "phone"] as const)
          for (const second of ways)
            for (const time of FEW || (early === 200 && name === "every 3")
              ? [0, 1, 2, 3, 4, 5]
              : [-1]) {
              if (before === "skipped" && !/^every/.test(name)) continue;
              if (before === "open" && !/^daily/.test(name)) continue;
              if (
                FEW &&
                !["every 3", "daily", "every 3 and daily 21"].includes(name)
              )
                continue;
              if (
                FEW &&
                (first === "phone" ||
                  second === "bulk pin" ||
                  before === "open")
              )
                continue;
              m++;
              if (SHARD >= 0 && m % 3 !== SHARD) continue;
              n = m;
              if (second === "row" && first === "row") continue;
              const at = time < 0 ? (m + Math.floor(m / 6)) % 6 : time;
              const [gap, back] =
                at === 0
                  ? [75, 0]
                  : at === 1
                    ? [early + 2, 2]
                    : at === 2
                      ? [75, 130]
                      : at === 3
                        ? [early + 90, 90 + early]
                        : at === 4
                          ? [early + 10, 7]
                          : [early + 240, 60];
              await truncateAllTables(prisma);
              const j = new Journey("P38");
              await j.start("2026-06-30 00:00", plans);
              const slot = +j.t(slotText);
              const bulk = async (e: any) => {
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
                          idempotencyKey: `d38-${n}-${Math.random().toString(36).slice(2)}`,
                          skipped: false,
                          ...e,
                        },
                      ],
                    },
                  } as any,
                );
                const x = r.data?.entries?.[0];
                return {
                  said: `${x?.status ?? r.status}${x?.reason ? ` ${x.reason}` : ""}`,
                  ok: ["inserted", "updated"].includes(x?.status),
                  known: ["alreadyTaken", "duplicate"].includes(x?.status),
                  refused:
                    !x || ["skipped", "error", "invalid"].includes(x.status),
                  takenAt: x?.takenAt,
                };
              };
              const page = async (b: any) => {
                const r: any = await callRoute(
                  intakePOST as any,
                  {
                    method: "POST",
                    route: "/api/medications/{id}/intake",
                    params: { id: j.id },
                    auth: j.auth,
                    body: { skipped: false, ...b },
                  } as any,
                );
                return {
                  said: `${r.status}${r.data?.alreadyTaken ? " already" : ""}`,
                  ok: r.status < 300 && !r.data?.alreadyTaken,
                  known: !!r.data?.alreadyTaken,
                  refused: r.status >= 300,
                  takenAt: r.data?.takenAt,
                };
              };
              const iso = (x: number) => new Date(x).toISOString();
              const S = iso(slot);
              let rowId: string | undefined;
              const send = async (
                way: (typeof ways)[number],
                now: number,
                takenAt: number,
              ) => {
                vi.setSystemTime(new Date(now));
                const T = iso(takenAt);
                if (way === "row") {
                  if (!rowId) return null;
                  const r: any = await callRoute(
                    statusPOST as any,
                    {
                      method: "POST",
                      route: "/api/medications/intake",
                      auth: j.auth,
                      body: { intakeId: rowId, status: "taken", takenAt: T },
                    } as any,
                  );
                  return {
                    said: `${r.status}`,
                    ok: r.status < 300,
                    known: r.status < 300,
                    refused: r.status >= 300,
                    takenAt: r.data?.takenAt,
                  };
                }
                if (way === "page")
                  return page({ scheduledFor: S, takenAt: T });
                if (way === "page pin")
                  return page({
                    scheduledFor: S,
                    forceSlotInstant: S,
                    takenAt: T,
                  });
                if (way === "bulk")
                  return bulk({ scheduledFor: S, takenAt: T });
                const pin = await bulk({
                  scheduledFor: S,
                  forceSlotInstant: S,
                  takenAt: T,
                });
                if (way === "bulk pin" || !pin.refused) return pin;
                const plain = await bulk({ scheduledFor: S, takenAt: T });
                return { ...plain, said: `${pin.said}, then ${plain.said}` };
              };
              const last = slot - days * 24 * H;
              const lastDay = j.f(new Date(last)).slice(0, 5);
              if (before === "skipped") {
                const day = new Date(last - days * 24 * H);
                if (+day > +j.t("2026-06-30 00:00")) {
                  vi.setSystemTime(day);
                  await page({ scheduledFor: iso(+day), takenAt: iso(+day) });
                }
                vi.setSystemTime(new Date(last));
                await page({ skipped: true, scheduledFor: iso(last) });
              } else if (before === "taken") {
                vi.setSystemTime(new Date(last));
                await page({ scheduledFor: iso(last), takenAt: iso(last) });
              }
              const t1 = slot - early * 6e4;
              await j.see(
                new Date(t1)
                  .toLocaleString("sv-SE", { timeZone: j.tz })
                  .slice(0, 16),
              );
              rowId = (
                await prisma.medicationIntakeEvent.findFirst({
                  where: {
                    medicationId: j.id,
                    scheduledFor: new Date(slot),
                    deletedAt: null,
                  },
                })
              )?.id;
              const count = () =>
                prisma.medicationIntakeEvent.count({
                  where: {
                    medicationId: j.id,
                    deletedAt: null,
                    takenAt: { not: null },
                  },
                });
              const c0 = await count();
              const r1 = await send(first, t1, t1);
              const c1 = await count();
              if (!r1 || r1.refused) {
                if (r1)
                  appendFileSync(
                    OUT,
                    `FIRST REFUSED | ${name} | ${before} before | ${early} min early | ${first} ${r1.said}\n`,
                  );
                continue;
              }
              const t2 = t1 + gap * 6e4;
              const r2 = await send(second, t2, t2 - back * 6e4);
              if (!r2) continue;
              const c2 = await count();
              const s = await j.see(
                new Date(t2 + 6e4)
                  .toLocaleString("sv-SE", { timeZone: j.tz })
                  .slice(0, 16),
              );
              const bad: string[] = [];
              if (c1 !== c0 + 1) bad.push(`FIRST STORED ${c1 - c0}`);
              if (c2 > c1) bad.push("TWO DOSES");
              if (c2 < c1) bad.push("DOSE GONE");
              if (c2 === c1 && !r2.known)
                bad.push(r2.refused ? "SECOND REFUSED" : "SECOND SAYS STORED");
              if (
                s.list.endsWith("07-08 14:00") ||
                /14:00:(due|overdue|pending|upcoming)/.test(s.today)
              )
                bad.push("ASKED AGAIN");
              appendFileSync(
                OUT,
                `${bad.join("+") || "ok"} | ${name} | ${before} before | ${early} min early | ${first}, then ${second} | ${gap} min later, taken ${back} before | ${r1.said} / ${r2.said} | list ${s.list} today ${s.today} extra ${s.extra || "-"} counts ${s.adh} last ${lastDay}\n`,
              );
            }
}, 3_500_000);
