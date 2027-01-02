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
import { getPrismaClient, truncateAllTables } from "../setup";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { callRoute } from "../../kit/call-route";
import { openActivityDoses } from "@/lib/push-relay/live-activity";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import { moveZone, Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const day = (n: number) =>
  new Date(Date.UTC(2026, 6, n, 12)).toISOString().slice(0, 10);
const P = (time: string, o: Partial<Plan> = {}): Plan => ({
  key: "D",
  time,
  ...o,
});
const look = async (j: Journey, n: number, hm: string) => {
  const when = `${day(n)} ${hm}`;
  await j.see(when);
  const l = await openActivityDoses(j.userId, new Date());
  j.w(
    `      lock   ${l.map((x: any) => `${j.f(x.scheduledFor)}:${x.resolved?.state}`).join(" ")}`,
  );
  try {
    const b: any = await (buildMedsTodayBlock as any)(
      getPrismaClient(),
      j.userId,
      j.tz,
      new Date(),
    );
    j.w(
      `      dash   ${`${j.f(b.nextDueAt)} overdue=${b.nextDueOverdue ?? b.overdue} n=${b.scheduledToday}/${b.takenToday}/${b.skippedToday}`}`.slice(
        0,
        300,
      ),
    );
  } catch (e) {
    j.w(`      dash   ERR ${String(e).slice(0, 120)}`);
  }
};
const bulkSkip = async (j: Journey, when: string, at = when) => {
  j.at(when);
  const res: any = await callRoute(
    bulkPOST as any,
    {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: j.auth,
      body: {
        entries: [
          {
            medicationId: j.id,
            skipped: true,
            idempotencyKey: `sk-${when.replace(/\W/g, "")}-${Math.random()}`,
            scheduledFor: j.t(at).toISOString(),
          },
        ],
      },
    } as any,
  );
  j.w(
    `${when}  BULK SKIP for ${at} -> ${res.status} ${JSON.stringify(res.data?.entries?.[0]?.status ?? res.error ?? "")}`,
  );
};
const T = "09:00";
const bulkTake = async (j: Journey, when: string) => {
  j.at(when);
  const res: any = await callRoute(
    bulkPOST as any,
    {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: j.auth,
      body: {
        entries: [
          {
            medicationId: j.id,
            skipped: false,
            idempotencyKey: `tk-${Math.random()}`,
            takenAt: j.t(when).toISOString(),
            scheduledFor: j.t(when).toISOString(),
          },
        ],
      },
    } as any,
  );
  j.w(
    `${when}  BULK TAKE -> ${res.status} ${JSON.stringify(res.data?.entries?.[0]?.status ?? res.error ?? "")}`,
  );
};

/** Two rolling plans, both first doses, no move: only 08:00 is taken. Who still shows 09:00, and does a reminder come? */
it("second first dose nobody took", async () => {
  for (const [x, y] of [
    [3, 7],
    [7, 3],
    [7, 7],
    [1, 7],
  ])
    for (const how of ["named", "unnamed", "skip", "nothing"]) {
      const j = new Journey(`SF R0800x${x} R0900x${y} ${how}`);
      j.tz = "Europe/Berlin";
      await j.start(`${day(1)} 00:00`, [
        P("08:00", { every: x, dose: "1 mg" }),
        P("09:00", { every: y, dose: "2 mg" }),
      ]);
      await look(j, 1, "07:50");
      if (how === "named")
        await j.take(`${day(1)} 08:02`, { named: `${day(1)} 08:00` });
      if (how === "unnamed") await j.take(`${day(1)} 08:02`);
      if (how === "skip")
        await j.take(`${day(1)} 08:02`, {
          skip: true,
          named: `${day(1)} 08:00`,
        });
      for (const hm of [
        "08:30",
        "09:00",
        "09:05",
        "09:40",
        "10:30",
        "12:00",
        "14:00",
        "18:00",
      ])
        await look(j, 1, hm);
      await look(j, 2, "09:30");
      await look(j, 2, "18:00");
    }
}, 600_000);

/** An established pair of plans: every dose recorded by name on its day, then the next day both fall due and only 08:00 is taken. */
it("established pair", async () => {
  for (const [x, y] of [
    [3, 6],
    [3, 7],
    [7, 7],
    [7, 14],
    [1, 7],
  ])
    for (const gap of ["09:02", "12:30"])
      for (const how of ["named", "skip", "nothing"]) {
        const j = new Journey(
          `SE R0800x${x} R0900x${y} second at ${gap} ${how}`,
        );
        j.tz = "Europe/Berlin";
        await j.start(`${day(1)} 00:00`, [
          P("08:00", { every: x, dose: "1 mg" }),
          P("09:00", { every: y, dose: "2 mg" }),
        ]);
        let both = 1 + y;
        while ((both - 1) % x !== 0) both += y;
        if (both > 28) continue; // the test session ends after 30 days
        for (let n = 1; n < both; n++) {
          const a = (n - 1) % x === 0,
            b = (n - 1) % y === 0;
          if (b && !a) await look(j, n, "09:01"); // only the second plan is due: is it asked?
          if (a) await j.take(`${day(n)} 08:02`, { named: `${day(n)} 08:00` });
          if (b) await j.take(`${day(n)} ${gap}`, { named: `${day(n)} 09:00` });
        }
        await look(j, both, "07:50");
        if (how === "named")
          await j.take(`${day(both)} 08:02`, { named: `${day(both)} 08:00` });
        if (how === "skip")
          await j.take(`${day(both)} 08:02`, {
            skip: true,
            named: `${day(both)} 08:00`,
          });
        for (const hm of ["08:30", "09:00", "09:40", "10:30", "14:00", "18:00"])
          await look(j, both, hm);
        await look(j, both + 1, "09:30");
      }
}, 900_000);
