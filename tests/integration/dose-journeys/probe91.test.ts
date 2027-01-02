import { afterEach, beforeEach, it, vi } from "vitest";
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn().mockResolvedValue({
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
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("late answers of an old picture", async () => {
  const OUT = `${process.cwd()}/journeys-out/X91-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const day = (d: number, t: string) =>
    `2026-07-${String(d).padStart(2, "0")} ${t}`;
  const CHANGES = {
    "no change": [1, "09:00"],
    "1 to 2": [2, "09:00"],
    "1 to 3": [3, "09:00"],
    "09:00 to 08:00": [1, "08:00"],
    "1 to 2 and 08:00": [2, "08:00"],
  } as const;
  for (const [change, [every, time]] of Object.entries(CHANGES))
    for (const beside of ["alone", "fixed 13:00"])
      for (const first of ["take", "skip"])
        for (const late of ["take", "skip"])
          for (const d of [2, 3])
            for (const pinned of late === "take" ? [false, true] : [false]) {
              const other =
                beside === "alone" ? [] : [{ key: "B", time: "13:00" }];
              const j = new Journey(`x91-${++n}`);
              await j.start(day(1, "00:00"), [
                { key: "A", time: "09:00", every: 1 },
                ...other,
              ]);
              await j.take(day(1, "09:00"), { named: day(1, "09:00") });
              if (other.length)
                await j.take(day(1, "13:00"), { named: day(1, "13:00") });
              if (change !== "no change")
                await j.med(day(2, "12:00"), {
                  schedules: [
                    wire({ key: "A", time, every }),
                    ...other.map(wire),
                  ],
                });
              for (const x of [3, 4]) await j.nightly(day(x, "03:30"));
              const s: any = await j.see(day(4, "10:00"));
              const list = `2026-${s.list.slice(4).trim()}`;
              const go: string[] = [];
              let bad = "";
              const rowsOf = async () =>
                (
                  await prisma.medicationIntakeEvent.findMany({
                    where: {
                      medicationId: j.id,
                      deletedAt: null,
                      OR: [
                        { takenAt: { not: null } },
                        { skipped: true, autoMissed: false },
                      ],
                    },
                    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
                  })
                )
                  .filter((x) => j.f(x.scheduledFor) > "07-02")
                  .map(
                    (x) =>
                      `${j.f(x.scheduledFor)}${x.skipped ? "S" : "@" + j.f(x.takenAt)}`,
                  );
              try {
                await j.take(day(4, "10:00"), {
                  named: list,
                  skip: first === "skip",
                });
                const mid: any = await j.see(day(4, "18:00"));
                const before = await rowsOf();
                vi.setSystemTime(j.t(day(4, "18:00")));
                const send = async (pin: boolean) => {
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
                            scheduledFor: j.t(day(d, "09:00")).toISOString(),
                            ...(pin && {
                              forceSlotInstant: j
                                .t(day(d, "09:00"))
                                .toISOString(),
                            }),
                            ...(late === "skip"
                              ? { skipped: true }
                              : {
                                  takenAt: j.t(day(d, "09:05")).toISOString(),
                                }),
                            idempotencyKey: `x91-${n}`,
                          },
                        ],
                      },
                    } as any,
                  );
                  const t = JSON.stringify(r.data ?? r.error ?? "");
                  go.push(
                    `${r.status}:${t.match(/"status":"([a-zA-Z_]+)"/)?.[1]}${t.includes("force_slot") ? "/force_slot" : ""}`,
                  );
                  if (pin && t.includes("force_slot")) await send(false);
                };
                await send(pinned);
                const after = await rowsOf();
                const e: any = await j.see(day(4, "18:05"));
                if (
                  late === "take" &&
                  !after.some((r) => r.endsWith(`@07-0${d} 09:05`))
                )
                  bad += "+TAKE LOST";
                if (
                  first === "take" &&
                  !after.some((r) => r.endsWith("@07-04 10:00"))
                )
                  bad += "+FIRST TAKE GONE";
                if (
                  late === "skip" &&
                  e.list !== mid.list &&
                  !mid.list.includes(`07-0${d} `)
                )
                  bad += "+NEXT DOSE MOVED";
                if (
                  late === "take" &&
                  /overdue/.test(e.card) &&
                  !/overdue/.test(mid.card)
                )
                  bad += "+ASKED AGAIN";
                appendFileSync(
                  OUT,
                  `${bad.slice(1) || "ok"} | ${change} | ${beside} | ${first} on the 4th, then ${late} of the ${d} | ${pinned ? "pinned" : "named"} | list ${s.list.slice(4)} | ${go.join(" , ")} | before ${before.join(", ")} | stored ${after.join(", ")} | next ${mid.list.slice(4)} then ${e.list.slice(4)} ${e.card}\n`,
                );
              } catch (e) {
                appendFileSync(
                  OUT,
                  `ERROR | ${change} | ${beside} | ${first} ${late} ${d} | ${String(e).slice(0, 200)}\n`,
                );
              }
            }
}, 2_400_000);
