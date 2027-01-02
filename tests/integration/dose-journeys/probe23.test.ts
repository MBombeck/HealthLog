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
/** An extra dose at the exact minute of a planned one: its own row, the planned dose as it was. */
it("extra at the minute", async () => {
  const OUT = `${process.cwd()}/journeys-out/X23.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const D = "2026-07-08";
  const sets: [string, Plan[], string][] = [
    ["08", [{ key: "A", time: "08:00" }], "08:00"],
    ["08+20", [{ key: "A", time: ["08:00", "20:00"] }], "08:00"],
    ["WE", [{ key: "A", time: "08:00", days: "WE" }], "08:00"],
    ["every 7", [{ key: "A", time: "08:00", every: 7 }], "08:00"],
    [
      "every 7 and daily 20",
      [
        { key: "A", time: "08:00", every: 7 },
        { key: "B", time: "20:00" },
      ],
      "08:00",
    ],
    [
      "daily 08 and every 7 at 12",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "12:00", every: 7 },
      ],
      "08:00",
    ],
    [
      "daily 08 and WE 12",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "12:00", days: "WE" },
      ],
      "12:00",
    ],
  ];
  for (const [name, plans, slot] of sets)
    for (const planned of [
      "open",
      "taken on the minute",
      "taken 4 min late",
      "skipped",
      "taken after the extra one",
    ])
      for (const at of ["sent at the minute", "typed 40 min later"])
        for (const way of ["extra dose", "extra dose, twice"]) {
          await truncateAllTables(prisma);
          const j = new Journey("P23");
          await j.start("2026-07-01 00:00", plans);
          await prisma.session.updateMany({
            data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
          });
          for (const p of plans)
            for (const t of [p.time].flat())
              for (const k of p.every || p.days ? [1] : [1, 2, 3, 4, 5, 6, 7])
                await j.take(`2026-07-0${k} ${t}`, {
                  named: `2026-07-0${k} ${t}`,
                });
          await j.see(`${D} 07:00`);
          const s = +j.t(`${D} ${slot}`),
            iso = (t: number) => new Date(t).toISOString();
          const send = async (t: number, body: any) => {
            vi.setSystemTime(t);
            return callRoute(
              intakePOST as any,
              {
                method: "POST",
                route: "/api/medications/{id}/intake",
                params: { id: j.id },
                auth: j.auth,
                headers: { "idempotency-key": `x23-key-${++n}` },
                body,
              } as any,
            ) as any;
          };
          if (planned === "taken on the minute")
            await send(s, {
              skipped: false,
              scheduledFor: iso(s),
              takenAt: iso(s),
            });
          if (planned === "taken 4 min late")
            await send(s + 240_000, {
              skipped: false,
              scheduledFor: iso(s),
              takenAt: iso(s + 240_000),
            });
          if (planned === "skipped")
            await send(s, { skipped: true, scheduledFor: iso(s) });
          const live = () =>
            prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                deletedAt: null,
                scheduledFor: {
                  gte: new Date(s - 36e5),
                  lte: new Date(s + 36e5),
                },
              },
              orderBy: { createdAt: "asc" },
            });
          const was = (await live()).filter((r) => r.takenAt || r.skipped);
          const now =
            at === "sent at the minute"
              ? Math.max(s, planned === "taken 4 min late" ? s + 240_000 : s) +
                2000
              : s + 40 * 60_000;
          const a = await send(now, {
            skipped: false,
            takenAt: iso(s),
            extraDose: true,
          });
          const second = way.endsWith("twice")
            ? await send(now + 90_000, {
                skipped: false,
                takenAt: iso(s),
                extraDose: true,
              })
            : null;
          if (planned === "taken after the extra one")
            await send(now + 180_000, {
              skipped: false,
              scheduledFor: iso(s),
              takenAt: iso(now + 180_000),
            });
          const rows = (await live()).filter((r) => r.takenAt || r.skipped);
          const show = rows
            .map(
              (r) =>
                `${iso(+r.scheduledFor).slice(11, 23)}<-${r.takenAt ? iso(+r.takenAt).slice(11, 23) : "skip"} ${r.attributionSource}`,
            )
            .join("; ");
          const see = await j.see(
            new Date(now + 240_000)
              .toLocaleString("sv-SE", { timeZone: j.tz })
              .slice(0, 16),
          );
          const extras = rows.filter(
            (r) =>
              r.takenAt &&
              r.attributionSource === "USER_PIN" &&
              Math.abs(+r.takenAt - +r.scheduledFor) < 1000 &&
              +r.scheduledFor !== s,
          );
          const main = rows.filter((r) => !extras.includes(r));
          const wantExtra =
            second &&
            !second.data?.alreadyTaken &&
            second.status < 300 &&
            second.data?.id !== a.data?.id
              ? 2
              : 1;
          const bad: string[] = [];
          if (extras.length !== wantExtra)
            bad.push(`${extras.length} EXTRA ROWS of ${wantExtra}`);
          if (
            was.length &&
            !(
              main.length === 1 &&
              main[0]!.id === was[0]!.id &&
              +main[0]!.scheduledFor === +was[0]!.scheduledFor &&
              +(main[0]!.takenAt ?? 0) === +(was[0]!.takenAt ?? 0) &&
              main[0]!.skipped === was[0]!.skipped
            )
          )
            bad.push("THE PLANNED ROW CHANGED");
          const state =
            see.today.split(" ").find((x) => x.startsWith(slot)) ?? "none";
          const single = plans.length === 1 && plans[0]!.every;
          if (planned === "open" && !single && !/due|overdue/.test(state))
            bad.push("OPEN DOSE GONE");
          if (planned.startsWith("taken") && !/taken/.test(state))
            bad.push("TAKEN DOSE NOT TAKEN");
          if (planned === "skipped" && !/skipped/.test(state))
            bad.push("SKIP GONE");
          if (planned !== "open" && see.list.slice(4) === `07-08 ${slot}`)
            bad.push("LIST ASKS AGAIN");
          appendFileSync(
            OUT,
            `${bad.join("+") || "ok"} | ${name} | planned ${planned} | ${at} | ${way} | ${a.status}${a.data?.alreadyTaken ? " already" : ""}${second ? ` / ${second.status}${second.data?.alreadyTaken ? " already" : ""}` : ""} | ${show} | today ${see.today} | list ${see.list}\n`,
          );
        }
}, 3_000_000);
