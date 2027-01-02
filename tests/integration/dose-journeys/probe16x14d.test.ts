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
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** One dose of a plan counted from the last dose, taken so many days late in every way there is. */
const d = (n: number) =>
  new Date(Date.UTC(2026, 6, n, 12)).toISOString().slice(0, 10);
const ways = [
  "phone notification",
  "phone notification, sent twice",
  "tap, server time",
  "tap",
  "tap, pinned",
  "unnamed",
  "batch sent 6 h later",
  "batch sent twice",
  "single sent twice",
  "form, by hand on the day",
  "form, by hand the next day",
  "second phone after 5 s",
  "second phone after 20 min",
  "second phone, batch",
] as const;
const run = (file: string, every: number, beside: Plan[]) => async () => {
  const OUT = `${process.cwd()}/journeys-out/${file}.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  for (const late of [0, 1, 2, 3, 4, 5, 8])
    for (const clock of ["07:30", "09:10", "21:30"])
      for (const way of ways) {
        await truncateAllTables(getPrismaClient());
        const j = new Journey(`P16 ${file}`);
        await j.start(`${d(1)} 00:00`, [
          { key: "A", time: "09:00", every },
          ...beside,
        ]);
        const side = async (from: number, to: number) => {
          if (beside.length)
            for (let k = from; k < to; k++)
              await j.take(`${d(k)} 20:02`, { named: `${d(k)} 20:00` });
        };
        await j.take(`${d(1)} 09:02`, { named: `${d(1)} 09:00` });
        const due = 1 + every,
          day = due + late;
        await side(1, day);
        await getPrismaClient().session.updateMany({
          data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
        });
        const slot = `${d(due)} 09:00`,
          when = `${d(day)} ${clock}`;
        const before = await j.see(when);
        const base = new Set(
          (
            await prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                takenAt: { not: null },
                deletedAt: null,
              },
            })
          ).map((x) => x.id),
        );
        const t = +j.t(when),
          iso = (ms: number) => new Date(ms).toISOString();
        const s = j.t(slot).toISOString();
        const single = async (
          at: number,
          body: any,
          key = `k16-${file}-${++n}`,
        ) => {
          vi.setSystemTime(at);
          const r: any = await callRoute(
            intakePOST as any,
            {
              method: "POST",
              route: "/api/medications/{id}/intake",
              params: { id: j.id },
              auth: j.auth,
              headers: { "idempotency-key": key },
              body: { skipped: false, ...body },
            } as any,
          );
          return `${r.status}${r.data?.alreadyTaken ? " already" : ""}`;
        };
        const batch = async (
          at: number,
          taken: number,
          key = `b16-${file}-${++n}`,
          both = false,
        ) => {
          vi.setSystemTime(at);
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
                    skipped: false,
                    idempotencyKey: key,
                    scheduledFor: s,
                    ...(both && { forceSlotInstant: s }),
                    takenAt: iso(taken),
                  },
                ],
              },
            } as any,
          );
          return `${r.status} ${r.data?.entries?.[0]?.status}`;
        };
        const H = 3_600_000;
        const real = t + 7_000;
        let a: string[] = [];
        let end = real;
        if (way === "phone notification")
          a = [await batch(real, real, undefined, true)];
        else if (way === "phone notification, sent twice")
          a = [
            await batch(real, real, `p16-${file}-${++n}`, true),
            await batch((end = real + 2 * H), real, `p16-${file}-${n}`, true),
          ];
        else if (way === "tap, server time")
          a = [await single(real, { scheduledFor: s })];
        else if (way === "tap")
          a = [await single(real, { scheduledFor: s, takenAt: iso(real) })];
        else if (way === "tap, pinned")
          a = [await single(real, { forceSlotInstant: s, takenAt: iso(real) })];
        else if (way === "unnamed")
          a = [await single(real, { takenAt: iso(real) })];
        else if (way === "batch sent 6 h later")
          a = [await batch((end = real + 6 * H), real)];
        else if (way === "batch sent twice")
          a = [
            await batch(real + 1000, real, `t16-${file}-${++n}`),
            await batch((end = real + 2 * H), real, `t16-${file}-${n}`),
          ];
        else if (way === "single sent twice")
          a = [
            await single(
              real,
              { scheduledFor: s, takenAt: iso(real) },
              `s16-${file}-${++n}`,
            ),
            await single(
              (end = real + 2 * H),
              { scheduledFor: s, takenAt: iso(real) },
              `s16-${file}-${n}`,
            ),
          ];
        else if (way === "form, by hand on the day")
          a = [
            await single((end = t + H), { scheduledFor: s, takenAt: iso(t) }),
          ];
        else if (way === "form, by hand the next day")
          a = [
            await single((end = t + 24 * H), {
              scheduledFor: s,
              takenAt: iso(t),
            }),
          ];
        else if (way === "second phone, batch")
          a = [
            await single(real, { scheduledFor: s, takenAt: iso(real) }),
            await batch((end = real + 9000), real + 5000),
          ];
        else {
          const gap = way.includes("5 s") ? 5000 : 20 * 60_000;
          a = [
            await single(real, { scheduledFor: s, takenAt: iso(real) }),
            await single((end = real + gap), {
              scheduledFor: s,
              takenAt: iso(real + gap),
            }),
          ];
        }
        const rows = (
          await prisma.medicationIntakeEvent.findMany({
            where: {
              medicationId: j.id,
              takenAt: { not: null },
              deletedAt: null,
            },
          })
        ).filter((x) => !base.has(x.id));
        vi.setSystemTime(end + 60_000);
        const list = (
          await j.see(
            new Date(end + 60_000)
              .toLocaleString("sv-SE", { timeZone: j.tz })
              .slice(0, 16),
          )
        ).list;
        vi.mocked(dispatchNotification).mockClear();
        const lab = await j.labels();
        for (let k = 0; k <= every + 1; k++)
          for (const c of ["09:07", "14:00"]) {
            const at = +j.t(`${d(day + k)} ${c}`);
            if (at < end + 120_000) continue;
            vi.setSystemTime(at);
            await (handleReminderCheck as any)([]);
          }
        const told = [
          ...new Set(
            vi
              .mocked(dispatchNotification)
              .mock.calls.filter(
                ([p]: any) => lab.get(p.metadata.scheduleId) === `roll${every}`,
              )
              .map(([p]: any) => j.f(p.metadata.scheduledAt)),
          ),
        ];
        const next = `${d(day + every)} 09:00`.slice(5);
        const bad =
          [
            rows.length !== 1 ? `${rows.length} DOSES` : "",
            list.slice(4) !== next && !(beside.length && list.slice(4) < next)
              ? "NEXT"
              : "",
            told.some((x) => x < next) ? "ASKED AGAIN" : "",
            told.includes(next) ? "" : "NOT TOLD",
          ]
            .filter(Boolean)
            .join("+") || "ok";
        appendFileSync(
          OUT,
          `${bad} | every ${every}${beside.length ? " and daily" : ""} | ${late} days late at ${clock} | ${way} | stored ${rows.map((x) => (j.f(x.scheduledFor) === slot.slice(5) ? "planned" : +x.scheduledFor === +x.takenAt! ? "own time" : `on ${j.f(x.scheduledFor)}`)).join(", ") || "-"} | ${a.join(" / ")} | next ${list.slice(4)} want ${next} | told ${told.join(", ")} | before: list ${before.list}\n`,
        );
      }
};
it("late", run("L14d", 14, [{ key: "B", time: "20:00" }]), 3_000_000);
