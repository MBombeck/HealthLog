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
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const A = (time: string, o: Partial<Plan> = {}): Plan =>
  ({ key: "A", time, ...o }) as Plan;
/** How long a dose nobody took on Wednesday is offered, in which words and with how many reminders: under an unchanged daily plan, and after a change to it. */
it("the old open dose, changed against unchanged", async () => {
  const OUT = `${process.cwd()}/journeys-out/C34.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  const cases: [string, Plan, Plan | null, string][] = [
    ["daily 08 unchanged", A("08:00"), null, ""],
    ["daily 18 unchanged", A("18:00"), null, ""],
    ["daily 20 unchanged", A("20:00"), null, ""],
    ["WE 08 unchanged", A("08:00", { days: "WE" }), null, ""],
    ["every 2 08 unchanged", A("08:00", { every: 2 }), null, ""],
    ...(["11:40", "19:30", "22:00"] as const).flatMap((at) =>
      (
        [
          ["every 2 08", A("08:00", { every: 2 })],
          ["every 7 08", A("08:00", { every: 7 })],
          ["WE 08", A("08:00", { days: "WE" })],
          ["daily 08", A("08:00")],
        ] as [string, Plan][]
      ).flatMap(([b, p]) =>
        (
          [
            ["daily 08", A("08:00")],
            ["daily 18", A("18:00")],
            ["daily 20", A("20:00")],
          ] as [string, Plan][]
        )
          .filter(([a]) => a !== b)
          .map(
            ([a, q]) =>
              [`${b} to ${a} at ${at}`, p, q, at] as [
                string,
                Plan,
                Plan,
                string,
              ],
          ),
      ),
    ),
  ];
  for (const [name, before, after, at] of cases) {
    await truncateAllTables(prisma);
    const j = new Journey("P34");
    await j.start("2026-07-01 00:00", [before]);
    await prisma.session.updateMany({
      data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
    });
    for (let d = 1; d < 8; d++)
      if (
        before.every === 7 || before.days
          ? d === 1
          : before.every === 2
            ? d % 2 === 0
            : true
      )
        await j.take(`2026-07-0${d} ${before.time}`, {
          named: `2026-07-0${d} ${before.time}`,
        });
    const words: string[] = [];
    const sent: string[] = [];
    let last = "";
    let changed = !after;
    let end = "";
    for (let h = 7 * 2; h < 24 * 2 * 2 + 44; h++) {
      const now = new Date(+j.t("2026-07-08 00:00") + h * 18e5 + 12e4);
      const when = now.toLocaleString("sv-SE", { timeZone: j.tz }).slice(0, 16);
      if (!changed && when >= `2026-07-08 ${at}`) {
        await j.med(`2026-07-08 ${at}`, { schedules: [wire(after!)] }, name);
        changed = true;
        sent.push("CHANGE");
      }
      const s = await j.see(when);
      const old = /^200 07-08 /.test(s.list);
      if (old) end = when.slice(5);
      const text = `list ${s.list.slice(4)}, card ${s.card}, Today ${s.today || "-"}`;
      if (text !== last) words.push(`${when.slice(5)} ${text}`);
      last = text;
      if (s.sent) sent.push(`${when.slice(5)} ${s.sent.split("@")[1]}`);
    }
    const after2 = sent
      .slice(sent.indexOf("CHANGE") + 1)
      .filter((x) => / 07-08 /.test(x.slice(11))).length;
    appendFileSync(
      OUT,
      `${name} | Wednesday's dose last offered ${end || "never"} | reminders for it ${after ? "after the change " : ""}${after2} | sent ${sent.join("; ")} | ${words.join(" ;; ")}\n`,
    );
  }
}, 3_000_000);
