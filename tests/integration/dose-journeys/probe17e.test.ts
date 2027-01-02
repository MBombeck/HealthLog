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
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** The time or the weekday of a fixed plan is changed. Expectation written from the three rules alone. */
const add = (day: string, n: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5)
    .toISOString()
    .slice(0, 10);
const plus = (c: string, m: number) => {
  const [h, x] = c.split(":").map(Number);
  const t = h * 60 + x + m;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
type Doing = "taken" | "taken early" | "skipped" | "open";
const open = (today: string) =>
  today
    .split(" ")
    .filter((x) => x && !/taken|skipped/.test(x))
    .map((x) => x.slice(0, 5));
const times =
  (file: string, base: string, beside: Plan[], zone = "") =>
  async () => {
    const OUT = `${process.cwd()}/journeys-out/${file}.txt`;
    writeFileSync(OUT, "");
    const twice = [false, true];
    for (const oldT of ["08:00", "20:30"])
      for (const two of oldT === "20:30" ? [false] : twice)
        for (const doing of [
          "taken",
          "taken early",
          "skipped",
          "open",
        ] as Doing[])
          for (const at of oldT === "20:30"
            ? ["12:00", "20:40"]
            : ["07:55", "08:30", "11:00"])
            for (const neu of oldT === "20:30"
              ? ["08:00", "19:00", "21:30"]
              : ["07:00", "09:00", "14:00", "21:30"])
              for (const then of ["", "back", "14:40", "back and again"]) {
                if (oldT === "20:30" && at === "12:00" && doing !== "open")
                  continue;
                if ((at === "07:55" || at === "12:00") && doing === "taken")
                  continue;
                await truncateAllTables(getPrismaClient());
                const j = new Journey(`P17 ${file}`);
                const shape = (t: string): Plan[] => [
                  { key: "A", time: two ? [t, "18:00"].sort() : t },
                  ...beside,
                ];
                const D = base;
                await j.start(`${add(D, -2)} 00:00`, shape(oldT));
                for (const n of [-2, -1]) {
                  await j.take(`${add(D, n)} ${oldT}`, {
                    named: `${add(D, n)} ${oldT}`,
                  });
                  if (two)
                    await j.take(`${add(D, n)} 18:02`, {
                      named: `${add(D, n)} 18:00`,
                    });
                }
                if (beside.length)
                  await j.take(`${add(D, -2)} 20:02`, {
                    named: `${add(D, -2)} 20:00`,
                  });
                await getPrismaClient().session.updateMany({
                  data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
                });
                if (zone) await j.zone(`${add(D, -1)} 22:00`, zone);
                await j.see(`${D} 07:05`);
                if (doing === "taken")
                  await j.take(`${D} ${plus(oldT, 3)}`, {
                    named: `${D} ${oldT}`,
                  });
                if (doing === "taken early")
                  await j.take(`${D} ${plus(oldT, -50)}`, {
                    named: `${D} ${oldT}`,
                  });
                if (doing === "skipped")
                  await j.take(`${D} ${plus(oldT, -40)}`, {
                    named: `${D} ${oldT}`,
                    skip: true,
                  });
                let now = at,
                  cur = neu;
                await j.med(
                  `${D} ${at}`,
                  { schedules: shape(neu).map(wire) },
                  neu,
                );
                const more =
                  then === ""
                    ? []
                    : then === "back"
                      ? [oldT]
                      : then === "back and again"
                        ? [oldT, neu]
                        : [then];
                for (const t of more) {
                  now = plus(now, 3);
                  cur = t;
                  await j.med(
                    `${D} ${now}`,
                    { schedules: shape(t).map(wire) },
                    t,
                  );
                }
                const r = await j.see(`${D} ${plus(now, 2)}`);
                const answered = doing !== "open";
                const own = (s: string[]) =>
                  s.filter((x) => x !== "18:00" && x !== "20:00");
                const got = own(open(r.today));
                const past = (c: string, h: number) => plus(c, h * 60) < now;
                const first = r.list.slice(4);
                vi.mocked(dispatchNotification).mockClear();
                const lab = await j.labels();
                const told = async (a: number, b: number, day: string) => {
                  for (let m = a; m < b; m += 30) {
                    j.at(`${day} ${plus("00:00", m)}`);
                    await (handleReminderCheck as any)([]);
                  }
                };
                const [nh, nm] = now.split(":").map(Number);
                await told(
                  Math.ceil((nh * 60 + nm + 3) / 30) * 30 + 5,
                  1440,
                  D,
                );
                const late = vi
                  .mocked(dispatchNotification)
                  .mock.calls.map(([p]: any) => j.f(p.metadata.scheduledAt))
                  .filter(
                    (x) =>
                      x.startsWith(D.slice(5)) &&
                      !x.endsWith("18:00") &&
                      !x.endsWith("20:00"),
                  );
                vi.mocked(dispatchNotification).mockClear();
                const N = add(D, 1);
                const n1 = await j.see(`${N} 06:00`);
                const [ch, cm] = cur.split(":").map(Number);
                await told(ch * 60 + cm + 5, ch * 60 + cm + 36, N);
                const morrow = vi
                  .mocked(dispatchNotification)
                  .mock.calls.map(([p]: any) => j.f(p.metadata.scheduledAt));
                void lab;
                const bad: string[] = [];
                if (answered && got.length) bad.push("ASKED AGAIN on Today");
                if (answered && late.length) bad.push("REMINDED AGAIN");
                if (
                  answered &&
                  first.startsWith(D.slice(5)) &&
                  !/18:00|20:00/.test(first)
                )
                  bad.push("LIST ASKS AGAIN");
                if (!answered && got.join() !== cur)
                  bad.push(got.length ? "WRONG DOSE OPEN" : "VANISHED");
                if (
                  !answered &&
                  first !== `${D.slice(5)} ${cur}` &&
                  !(two && "18:00" < cur)
                )
                  bad.push(
                    past(cur, 3)
                      ? "LIST DOES NOT NAME IT (time long past)"
                      : "LIST DOES NOT NAME IT",
                  );
                if (
                  !answered &&
                  !r.card.startsWith(`${D.slice(5)} ${cur}`) &&
                  !two &&
                  !beside.length
                )
                  bad.push("CARD DOES NOT NAME IT");
                if (!answered && !late.some((x) => x.endsWith(cur)))
                  bad.push(
                    cur > now ? "NOT REMINDED" : "NOT REMINDED (time past)",
                  );
                if (late.some((x) => !x.endsWith(cur)))
                  bad.push("REMINDED OF THE OLD TIME");
                if (two && !open(r.today).includes("18:00"))
                  bad.push("18:00 GONE");
                if (!morrow.some((x) => x === `${N.slice(5)} ${cur}`))
                  bad.push("TOMORROW NOT REMINDED");
                if (own(open(n1.today)).join() !== cur)
                  bad.push("TOMORROW WRONG");
                appendFileSync(
                  OUT,
                  `${bad.join("+") || "ok"} | ${two ? "08:00 and 18:00" : oldT} | ${doing} | changed at ${at} to ${neu} | then ${then || "nothing"} | now ${cur} | today ${r.today} | list ${first} card ${r.card} | told ${[...new Set(late)].join(",")} | tomorrow ${n1.today} told ${[...new Set(morrow)].join(",")}\n`,
                );
              }
  };
const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** Once a week: to another weekday, by what happened to this week's dose. */
const days = (file: string, base: string, beside: Plan[]) => async () => {
  const OUT = `${process.cwd()}/journeys-out/${file}.txt`;
  writeFileSync(OUT, "");
  const wd = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
  for (const doing of [
    "taken",
    "skipped",
    "open",
    "taken two days later",
  ] as const)
    for (const lag of [0, 1, 2])
      for (let shift = 1; shift < 7; shift++)
        for (const then of ["", "back", "further"]) {
          if (doing === "taken two days later" && lag < 2) continue;
          const D = base;
          const w0 = wd(D);
          const shape = (w: number): Plan[] => [
            { key: "A", time: "08:00", days: DAYS[w % 7] },
            ...beside,
          ];
          await truncateAllTables(getPrismaClient());
          const j = new Journey(`P17 ${file}`);
          await j.start(`${add(D, -7)} 00:00`, shape(w0));
          await j.take(`${add(D, -7)} 08:02`, { named: `${add(D, -7)} 08:00` });
          await getPrismaClient().session.updateMany({
            data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
          });
          await j.see(`${D} 07:30`);
          if (doing === "taken")
            await j.take(`${D} 08:03`, { named: `${D} 08:00` });
          if (doing === "skipped")
            await j.take(`${D} 08:03`, { named: `${D} 08:00`, skip: true });
          if (doing === "taken two days later")
            await j.take(`${add(D, 2)} 09:00`, { named: `${D} 08:00` });
          const day = add(D, lag);
          let w = (w0 + shift) % 7;
          await j.med(
            `${day} 12:00`,
            { schedules: shape(w).map(wire) },
            DAYS[w],
          );
          if (then) {
            w = then === "back" ? w0 : (w + 1) % 7;
            await j.med(
              `${day} 12:05`,
              { schedules: shape(w).map(wire) },
              DAYS[w],
            );
          }
          let want = "";
          const lastTake =
            doing === "taken"
              ? D
              : doing === "taken two days later"
                ? add(D, 2)
                : add(D, -7);
          for (let n = 0; n < 15 && !want; n++) {
            const c = add(day, n);
            if (wd(c) !== w) continue;
            if (n === 0) continue;
            const real = doing === "taken" || doing === "taken two days later";
            if (
              real &&
              Math.abs(Date.parse(c) - Date.parse(lastTake)) / 864e5 < 3.5
            )
              continue;
            want = c;
          }
          const r = await j.see(`${day} 12:10`);
          vi.mocked(dispatchNotification).mockClear();
          const lab = await j.labels();
          let first = "";
          const seen: string[] = [];
          for (let n = 1; n < 15 && !first; n++) {
            j.at(`${add(day, n)} 08:10`);
            await (handleReminderCheck as any)([]);
            for (const [p] of vi.mocked(dispatchNotification).mock.calls as any)
              if (String(lab.get(p.metadata.scheduleId)).startsWith("fix08")) {
                seen.push(j.f(p.metadata.scheduledAt));
                first ||= j.f(p.metadata.scheduledAt);
              }
          }
          const bad: string[] = [];
          if (first !== `${want.slice(5)} 08:00`)
            bad.push(
              !first || first > want.slice(5)
                ? "TOLD TOO LATE"
                : "TOLD TOO EARLY",
            );
          const l = r.list.slice(4);
          if (!beside.length && l !== `${want.slice(5)} 08:00`)
            bad.push("LIST");
          appendFileSync(
            OUT,
            `${bad.join("+") || "ok"} | ${DAYS[w0]} ${doing} | changed ${lag} days later to ${DAYS[(w0 + shift) % 7]}${then ? ` then ${then} ${DAYS[w]}` : ""} | want ${want.slice(5)} | told ${first} | list ${l} card ${r.card} today ${r.today}\n`,
          );
        }
};
it("times(C5,", times("C5", "2026-07-08", [], "America/New_York"), 3_000_000);
it(
  "days(W3,2",
  days("W3", "2026-07-08", [{ key: "R", time: "20:00", every: 3 }]),
  3_000_000,
);
