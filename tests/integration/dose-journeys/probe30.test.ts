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
import { NextRequest } from "next/server";
import { getPrismaClient, truncateAllTables } from "../setup";
import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** One line with two times, or two lines: when does Today call the morning dose missed, and when the history? */
it("missed here, overdue there", async () => {
  const OUT = `${process.cwd()}/journeys-out/H30.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  for (const [name, plans] of [
    [
      "daily 08+21",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "21:00" },
      ],
    ],
    [
      "every 1 08+21",
      [
        { key: "A", time: "08:00", every: 1 },
        { key: "B", time: "21:00", every: 1 },
      ],
    ],
    ["every 1 08", [{ key: "A", time: "08:00", every: 1 }]],
    [
      "daily 08 + every 2 21",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "21:00", every: 2 },
      ],
    ],
  ] as [string, Plan[]][])
    for (const changed of [false, true]) {
      await truncateAllTables(prisma);
      const j = new Journey("P30");
      await j.start(
        "2026-07-01 00:00",
        changed ? [{ key: "A", time: "08:00", every: 7 }] : plans,
      );
      await prisma.session.updateMany({
        data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
      });
      if (!changed)
        for (const d of ["01", "02", "03", "04", "05", "06", "07"])
          for (const p of plans)
            if (!(p.every === 2 && +d % 2 === 0))
              await j.take(`2026-07-${d} ${p.time}`, {
                named: `2026-07-${d} ${p.time}`,
              });
      if (changed)
        await j.take("2026-07-01 08:00", { named: "2026-07-01 08:00" });
      for (const at of [
        "08:30",
        "11:30",
        "13:30",
        "16:30",
        "20:30",
        "20:44",
        "21:30",
      ]) {
        if (changed && at === "20:44")
          await j.med(
            "2026-07-08 20:40",
            { schedules: plans.map(wire) },
            "change",
          );
        const s = await j.see(`2026-07-08 ${at}`);
        const med = await prisma.medication.findFirstOrThrow();
        const r = await historyGET(
          new NextRequest(
            `http://localhost/api/medications/${med.id}/dose-history?from=2026-07-07T22:00:00Z&to=2026-07-08T22:00:00Z`,
          ),
          { params: Promise.resolve({ id: med.id }) } as never,
        );
        const h = (await r.json()).data?.rows
          ?.map((x: any) => `${j.f(x.at)}:${x.state}`)
          .join(" ");
        appendFileSync(
          OUT,
          `${name}${changed ? " from every 7 at 20:40" : ""} | ${at} | today ${s.today} | history ${h ?? r.status} | list ${s.list} | card ${s.card}\n`,
        );
      }
    }
}, 3_000_000);
