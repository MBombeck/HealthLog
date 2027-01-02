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
/** Changes at the edges: each dose due after the change is asked for once, each one taken is not. Want is written out by hand from the three rules. */
const add = (day: string, n: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + n * 864e5)
    .toISOString()
    .slice(0, 10);
const W = (t: string | string[], days?: string): Plan =>
  ({ key: "A", time: t, ...(days && { days }) }) as Plan;
interface Case {
  name: string;
  plans: Plan[];
  base?: string;
  takes: [string, string, boolean?][];
  changes: [string, Plan[]][];
  until: string;
  want: string[];
}
const D = "2026-07-08"; // a Wednesday
const on = (n: number, t: string) => `${add(D, n).slice(5)} ${t}`;
const days = (from: number, to: number, t: string) =>
  Array.from({ length: to - from + 1 }, (_, k) => on(from + k, t));
const before = (t: string, from = -3, to = -1): [string, string][] =>
  Array.from({ length: to - from + 1 }, (_, k) => [
    `${add(D, from + k)} ${t}`,
    `${add(D, from + k)} ${t}`,
  ]);
const d = (n: number, t: string) => `${add(D, n)} ${t}`;
const cases: Case[] = [
  {
    name: "23:30 open, at 00:10 to 22:00",
    plans: [W("23:30")],
    takes: before("23:30"),
    changes: [[d(1, "00:10"), [W("22:00")]]],
    until: d(3, "00:00"),
    want: [on(0, "23:30"), ...days(1, 2, "22:00")],
  },
  {
    name: "23:30 taken, at 00:10 to 22:00",
    plans: [W("23:30")],
    takes: [...before("23:30"), [d(0, "23:32"), d(0, "23:30")]],
    changes: [[d(1, "00:10"), [W("22:00")]]],
    until: d(3, "00:00"),
    want: days(1, 2, "22:00"),
  },
  {
    name: "23:30 taken at 00:20, then to 22:00",
    plans: [W("23:30")],
    takes: [...before("23:30"), [d(1, "00:20"), d(0, "23:30")]],
    changes: [[d(1, "00:30"), [W("22:00")]]],
    until: d(3, "00:00"),
    want: days(1, 2, "22:00"),
  },
  {
    name: "08:00 taken, next day at 07:00 to 09:00",
    plans: [W("08:00")],
    takes: [...before("08:00"), [d(0, "08:02"), d(0, "08:00")]],
    changes: [[d(1, "07:00"), [W("09:00")]]],
    until: d(3, "00:00"),
    want: days(1, 2, "09:00"),
  },
  {
    name: "08:00 taken, to 14:00, next day back",
    plans: [W("08:00")],
    takes: [...before("08:00"), [d(0, "08:02"), d(0, "08:00")]],
    changes: [
      [d(0, "10:00"), [W("14:00")]],
      [d(1, "10:00"), [W("08:00")]],
    ],
    until: d(3, "00:00"),
    want: [on(1, "08:00"), on(2, "08:00")],
  },
  {
    name: "08:00 open, to 14:00, 15:00 back",
    plans: [W("08:00")],
    takes: before("08:00"),
    changes: [
      [d(0, "10:00"), [W("14:00")]],
      [d(0, "15:00"), [W("08:00")]],
    ],
    until: d(2, "00:00"),
    want: [on(0, "14:00"), on(0, "08:00"), on(1, "08:00")],
  },
  {
    name: "08+20, both moved, morning taken",
    plans: [W(["08:00", "20:00"])],
    takes: [
      ...before("08:00"),
      ...before("20:00"),
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "10:00"), [W(["09:00", "21:00"])]]],
    until: d(2, "00:00"),
    want: [on(0, "21:00"), on(1, "09:00"), on(1, "21:00")],
  },
  {
    name: "08+12 to 11+20, morning taken",
    plans: [W(["08:00", "12:00"])],
    takes: [
      ...before("08:00"),
      ...before("12:00"),
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "10:00"), [W(["11:00", "20:00"])]]],
    until: d(2, "00:00"),
    want: [on(0, "20:00"), on(1, "11:00"), on(1, "20:00")],
  },
  {
    name: "08+12 to 12+20, morning taken",
    plans: [W(["08:00", "12:00"])],
    takes: [
      ...before("08:00"),
      ...before("12:00"),
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "10:00"), [W(["12:00", "20:00"])]]],
    until: d(2, "00:00"),
    want: [on(0, "12:00"), on(1, "12:00"), on(1, "20:00")],
  },
  {
    name: "08 to 08+20, taken",
    plans: [W("08:00")],
    takes: [...before("08:00"), [d(0, "08:02"), d(0, "08:00")]],
    changes: [[d(0, "10:00"), [W(["08:00", "20:00"])]]],
    until: d(2, "00:00"),
    want: [on(0, "20:00"), on(1, "08:00"), on(1, "20:00")],
  },
  {
    name: "08+20 to 20, morning open",
    plans: [W(["08:00", "20:00"])],
    takes: [...before("08:00"), ...before("20:00")],
    changes: [[d(0, "10:00"), [W("20:00")]]],
    until: d(2, "00:00"),
    want: [on(0, "20:00"), on(1, "20:00")],
  },
  {
    name: "08+20 to 12, morning taken",
    plans: [W(["08:00", "20:00"])],
    takes: [
      ...before("08:00"),
      ...before("20:00"),
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "10:00"), [W("12:00")]]],
    until: d(2, "00:00"),
    want: [on(1, "12:00")],
  },
  {
    name: "WE taken, to TH 20:00",
    plans: [W("08:00", "WE")],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "12:00"), [W("20:00", "TH")]]],
    until: d(16, "00:00"),
    want: [on(8, "20:00"), on(15, "20:00")],
  },
  {
    name: "WE open, to TH 20:00",
    plans: [W("08:00", "WE")],
    takes: [[d(-7, "08:02"), d(-7, "08:00")]],
    changes: [[d(0, "12:00"), [W("20:00", "TH")]]],
    until: d(9, "00:00"),
    want: [on(1, "20:00"), on(8, "20:00")],
  },
  {
    name: "WE taken, to TH, next day back to WE",
    plans: [W("08:00", "WE")],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [
      [d(0, "12:00"), [W("08:00", "TH")]],
      [d(1, "07:00"), [W("08:00", "WE")]],
    ],
    until: d(15, "00:00"),
    want: [on(7, "08:00"), on(14, "08:00")],
  },
  {
    name: "WE taken, to TH, next day 12:00 to FR",
    plans: [W("08:00", "WE")],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [
      [d(0, "12:00"), [W("08:00", "TH")]],
      [d(1, "12:00"), [W("08:00", "FR")]],
    ],
    until: d(17, "00:00"),
    want: [on(9, "08:00"), on(16, "08:00")],
  },
  {
    name: "WE taken, TU moved to TU a day before",
    plans: [W("08:00", "WE")],
    takes: [[d(-7, "08:02"), d(-7, "08:00")]],
    changes: [[d(-2, "12:00"), [W("08:00", "TU")]]],
    until: d(7, "00:00"),
    want: [on(-1, "08:00"), on(6, "08:00")],
  },
  {
    name: "WE taken, to SU",
    plans: [W("08:00", "WE")],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "12:00"), [W("08:00", "SU")]]],
    until: d(12, "00:00"),
    want: [on(4, "08:00"), on(11, "08:00")],
  },
  {
    name: "every 2 weeks WE taken, to TH",
    plans: [W("08:00", "WE;INTERVAL=2")],
    takes: [
      [d(-14, "08:02"), d(-14, "08:00")],
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "12:00"), [W("08:00", "TH;INTERVAL=2")]]],
    until: d(30, "00:00"),
    want: [on(15, "08:00"), on(29, "08:00")],
  },
  ...["07:58", "08:02", "23:50"].map((at): Case => ({
    name: `WE taken at ${at}, to every 2 weeks WE`,
    plans: [W("08:00", "WE")],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      [d(0, at), d(0, "08:00")],
    ],
    changes: [
      [d(at === "23:50" ? 1 : 0, "12:00"), [W("08:00", "WE;INTERVAL=2")]],
    ],
    until: d(29, "00:00"),
    want: [on(7, "08:00"), on(21, "08:00")],
  })),
  ...["07:58", "08:02"].map((at): Case => ({
    name: `WE taken at ${at}, to every 4 weeks WE, half`,
    plans: [W("08:00", "WE")],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      [d(0, "08:01"), d(0, "08:00")],
      [d(7, at), d(7, "08:00")],
    ],
    changes: [[d(7, "12:00"), [W("08:00", "WE;INTERVAL=4")]]],
    until: d(50, "00:00"),
    want: [on(21, "08:00"), on(49, "08:00")],
  })),
  ...["07:58", "08:02"].map((at): Case => ({
    name: `every 2 weeks WE taken at ${at}, to TU every 4 weeks, 13 days`,
    plans: [W("08:00", "WE;INTERVAL=2")],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      [d(7, at), d(7, "08:00")],
    ],
    changes: [[d(7, "12:00"), [W("08:00", "TU;INTERVAL=4")]]],
    until: d(49, "00:00"),
    want: [on(48, "08:00")],
  })),
  {
    name: "MO,WE,FR taken, to TU,TH,SA",
    plans: [W("08:00", "MO,WE,FR")],
    takes: [
      [d(-2, "08:02"), d(-2, "08:00")],
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "12:00"), [W("08:00", "TU,TH,SA")]]],
    until: d(4, "00:00"),
    want: [on(1, "08:00"), on(3, "08:00")],
  },
  {
    name: "daily taken, to MO,WE,FR 09:00",
    plans: [W("08:00")],
    takes: [...before("08:00"), [d(0, "08:02"), d(0, "08:00")]],
    changes: [[d(0, "08:30"), [W("09:00", "MO,WE,FR")]]],
    until: d(3, "00:00"),
    want: [on(2, "09:00")],
  },
  {
    name: "WE taken, daily beside, weekly to TH",
    plans: [W("08:00", "WE"), { ...W("20:00"), key: "B" }],
    takes: [
      [d(-7, "08:02"), d(-7, "08:00")],
      ...before("20:00"),
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "12:00"), [W("08:00", "TH"), { ...W("20:00"), key: "B" }]]],
    until: d(9, "00:00"),
    want: [...days(0, 7, "20:00"), on(8, "08:00"), on(8, "20:00")],
  },
  {
    name: "two daily plans trade places, first taken",
    plans: [W("08:00"), { ...W("20:00"), key: "B" }],
    takes: [
      ...before("08:00"),
      ...before("20:00"),
      [d(0, "08:02"), d(0, "08:00")],
    ],
    changes: [[d(0, "10:00"), [W("20:00"), { ...W("08:00"), key: "B" }]]],
    until: d(2, "00:00"),
    want: [on(0, "20:00"), on(1, "08:00"), on(1, "20:00")],
  },
  {
    name: "08:00 missed since yesterday, to 09:00",
    plans: [W("08:00")],
    takes: before("08:00", -4, -2),
    changes: [[d(0, "07:00"), [W("09:00")]]],
    until: d(2, "00:00"),
    want: [on(0, "09:00"), on(1, "09:00")],
  },
  {
    name: "08:00 missed, at 14:00 to 09:00",
    plans: [W("08:00")],
    takes: before("08:00"),
    changes: [[d(0, "14:00"), [W("09:00")]]],
    until: d(2, "00:00"),
    want: [on(1, "09:00")],
  },
  {
    name: "08:00 missed, at 14:00 to 13:00",
    plans: [W("08:00")],
    takes: before("08:00"),
    changes: [[d(0, "14:00"), [W("13:00")]]],
    until: d(2, "00:00"),
    want: [on(1, "13:00")],
  },
  {
    name: "08:00 missed, at 14:00 to 18:00",
    plans: [W("08:00")],
    takes: before("08:00"),
    changes: [[d(0, "14:00"), [W("18:00")]]],
    until: d(2, "00:00"),
    want: [on(0, "18:00"), on(1, "18:00")],
  },
  {
    name: "08+20, 08 missed, at 14:00 to 09+20",
    plans: [W(["08:00", "20:00"])],
    takes: [...before("08:00"), ...before("20:00")],
    changes: [[d(0, "14:00"), [W(["09:00", "20:00"])]]],
    until: d(2, "00:00"),
    want: [on(0, "20:00"), on(1, "09:00"), on(1, "20:00")],
  },
  {
    name: "08:00 and every 7 at 20, 08 missed, at 14:00 to 13:00",
    plans: [W("08:00"), { key: "B", time: "20:00", every: 7 } as Plan],
    takes: [...before("08:00"), [d(-3, "20:02"), d(-3, "20:00")]],
    changes: [
      [
        d(0, "14:00"),
        [W("13:00"), { key: "B", time: "20:00", every: 7 } as Plan],
      ],
    ],
    until: d(2, "00:00"),
    want: [on(1, "13:00")],
  },
  {
    name: "12:30 open, moved just before to 12:45",
    plans: [W("12:30")],
    takes: before("12:30"),
    changes: [[d(0, "12:29"), [W("12:45")]]],
    until: d(2, "00:00"),
    want: [on(0, "12:45"), on(1, "12:45")],
  },
  {
    name: "08:00 taken, to 14, to 15, to 16 on three days",
    plans: [W("08:00")],
    takes: [...before("08:00"), [d(0, "08:02"), d(0, "08:00")]],
    changes: [
      [d(0, "10:00"), [W("14:00")]],
      [d(0, "14:30"), [W("15:00")]],
      [d(0, "15:10"), [W("16:00")]],
    ],
    until: d(2, "00:00"),
    want: [on(1, "16:00")],
  },
];
it("edges", async () => {
  const OUT = `${process.cwd()}/journeys-out/M20.txt`;
  writeFileSync(OUT, "");
  for (const c of cases)
    for (const answers of ["nobody answers", "each is taken"]) {
      await truncateAllTables(getPrismaClient());
      const j = new Journey("P20");
      const first = c.takes.map(([, s]) => s.slice(0, 10)).sort()[0]!;
      await j.start(`${first} 00:00`, c.plans);
      await getPrismaClient().session.updateMany({
        data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
      });
      const script = [
        ...c.takes.map(([at, slot]) => ({
          at,
          go: () => j.take(at, { named: slot }),
        })),
        ...c.changes.map(([at, plans]) => ({
          at,
          go: () => j.med(at, { schedules: plans.map(wire) }, "change"),
        })),
      ].sort((a, b) => a.at.localeCompare(b.at));
      for (const x of script) {
        await j.see(x.at);
        await x.go();
      }
      vi.mocked(dispatchNotification).mockClear();
      const told: string[] = [];
      const asked = new Set<string>();
      const start = +j.t(c.changes[0]![0]);
      const last = c.changes.at(-1)![0];
      // Reminders and lists from the last change on; those between two changes count from the first.
      const local = (ms: number) =>
        new Date(ms).toLocaleString("sv-SE", { timeZone: j.tz }).slice(0, 16);
      void start;
      for (
        let t = Math.ceil((+j.t(last) + 60_000) / 18e5) * 18e5 + 3e5;
        t < +j.t(c.until);
        t += 18e5
      ) {
        vi.setSystemTime(t);
        await (handleReminderCheck as any)([]);
        const fresh = [
          ...new Set(
            vi
              .mocked(dispatchNotification)
              .mock.calls.map(([p]: any) => j.f(p.metadata.scheduledAt)),
          ),
        ];
        vi.mocked(dispatchNotification).mockClear();
        for (const f of fresh) {
          if (told.includes(f)) {
            if (answers === "each is taken")
              asked.add(`${f} AGAIN at ${local(t)}`);
            continue;
          }
          told.push(f);
          if (answers === "each is taken")
            await j.take(local(t), { named: `2026-${f}` });
        }
      }
      const after = (s: string) => s;
      const want = [...c.want].sort();
      const lastAt = last.slice(5);
      const need = want.filter((s) => s >= lastAt);
      const gone = need.filter((s) => !told.includes(after(s)));
      const more = told.filter((s) => !want.includes(s));
      const quiet = want.filter((s) => s < lastAt && !told.includes(s));
      const bad =
        [
          gone.length && `NOT TOLD ${gone.join()}`,
          more.length && `TOLD TOO MUCH ${more.join()}`,
          asked.size && [...asked].join(),
        ]
          .filter(Boolean)
          .join(" + ") || "ok";
      appendFileSync(
        OUT,
        `${bad} | ${c.name} | ${answers} | told ${told.join(", ")} | want ${want.join(", ")}${quiet.length ? ` | silent, past at the change: ${quiet.join()}` : ""}
`,
      );
    }
}, 3_000_000);
