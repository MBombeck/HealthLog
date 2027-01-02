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
import { callRoute } from "../../kit/call-route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const d = (n: number) => `2026-07-${String(n).padStart(2, "0")}`;
const P = (time: string | string[], o: Partial<Plan> = {}): Plan =>
  ({ key: "D", time, ...o }) as Plan;
let n = 0;
/** A dose Apple Health reports on a medication mirrored from there. */
const hk = async (j: Journey, when: string, taken: string, sched = taken) => {
  j.at(when);
  const id = `hk-${++n}`;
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
            idempotencyKey: id,
            externalId: id,
            source: "APPLE_HEALTH",
            takenAt: j.t(taken).toISOString(),
            scheduledFor: j.t(sched).toISOString(),
          },
        ],
      },
    } as any,
  );
  const e = res.data?.entries?.[0];
  j.w(
    `${when}  HEALTH taken ${taken} planned ${sched} -> ${res.status} ${e?.status ?? JSON.stringify(res.error ?? res).slice(0, 160)} at ${j.f(e?.intake?.scheduledFor)} ${e?.intake?.attributionSource ?? ""}`,
  );
};
const plans: [string, Plan[], string, string | null][] = [
  [
    "daily+weekly",
    [P("08:00"), P("09:00", { key: "W", every: 7 })],
    "08:00",
    "09:00",
  ],
  [
    "two rolling",
    [P("08:00", { every: 7 }), P("09:00", { key: "W", every: 7 })],
    "08:00",
    "09:00",
  ],
  ["daily", [P("08:00")], "08:00", null],
  ["weekly", [P("08:00", { every: 7 })], "08:00", null],
  ["two fixed", [P("08:00"), P("09:00", { key: "E" })], "08:00", "09:00"],
];
for (const [pn, ps, first, second] of plans)
  it(`a dose from Apple Health, ${pn}`, async () => {
    const at = (h: string, m: number) => {
      const t = new Date(`2026-07-08T${h}:00Z`);
      return `${d(8)} ${new Date(+t + m * 6e4).toISOString().slice(11, 16)}`;
    };
    const cases: [string, (j: Journey) => Promise<unknown>][] = [
      ...[0, 2, 10, 25, 50].map(
        (m) =>
          [
            `copy of the first after ${m}`,
            async (j: Journey) => {
              await j.take(at(first, 2), { named: `${d(8)} ${first}` });
              await hk(j, at(first, 55), at(first, 2 + m));
            },
          ] as [string, (j: Journey) => Promise<unknown>],
      ),
      [
        "copy planned for the first",
        async (j) => {
          await j.take(at(first, 2), { named: `${d(8)} ${first}` });
          await hk(j, at(first, 20), at(first, 12), `${d(8)} ${first}`);
        },
      ],
      [
        "first only from Health, twice",
        async (j) => {
          await hk(j, at(first, 5), at(first, 3));
          await hk(j, at(first, 20), at(first, 12));
        },
      ],
      ...(second
        ? ([
            [
              "second from Health, first by hand",
              async (j: Journey) => {
                await j.take(at(first, 2), { named: `${d(8)} ${first}` });
                await hk(j, at(second, 10), at(second, 5));
              },
            ],
            [
              "second from Health planned, five minutes early",
              async (j: Journey) => {
                await j.take(at(first, 2), { named: `${d(8)} ${first}` });
                await hk(j, at(second, 1), at(second, -5), `${d(8)} ${second}`);
              },
            ],
          ] as [string, (j: Journey) => Promise<unknown>][])
        : []),
    ];
    for (const [cn, act] of cases) {
      const j = new Journey(`AH ${pn} ${cn}`);
      await j.start(`${d(1)} 00:00`, ps);
      await getPrismaClient().medication.update({
        where: { id: j.id },
        data: {
          externalSource: "APPLE_HEALTH",
          externalId: `med-${++n}`,
        } as any,
      });
      for (let k = 1; k < 8; k++)
        for (const p of ps)
          if (!p.every || k === 1)
            await j.take(`${d(k)} ${p.time}`, { named: `${d(k)} ${p.time}` });
      await act(j);
      for (const h of ["10:20", "13:30", "20:30"]) await j.see(`${d(8)} ${h}`);
      await j.see(`${d(9)} 10:30`);
    }
  }, 600_000);
