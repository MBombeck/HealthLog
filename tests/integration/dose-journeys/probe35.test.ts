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
import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { openActivityDoses } from "@/lib/push-relay/live-activity";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import { loadNavCounts } from "@/lib/navigation/nav-counts";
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
/** The old open dose has ended: one word on every surface, no reminder, and it can still be entered by hand for its own day. */
it("after the old dose has ended", async () => {
  const OUT = `${process.cwd()}/journeys-out/G35.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const from: [string, Plan][] = [
    ["every 2 08", A("08:00", { every: 2 })],
    ["every 3 08", A("08:00", { every: 3 })],
    ["every 7 08", A("08:00", { every: 7 })],
    ["WE 08", A("08:00", { days: "WE" })],
    ["daily 08", A("08:00")],
  ];
  const to: [string, Plan | null][] = [
    ["unchanged", null],
    ["daily 08", A("08:00")],
    ["daily 07", A("07:00")],
    ["daily 18", A("18:00")],
    ["daily 20", A("20:00")],
  ];
  for (const beside of [false, true])
    for (const [b, before] of from)
      for (const [a, after] of to)
        for (const at of ["11:40", "19:30", "22:00"])
          for (const entry of ["page", "page, on the minute", "bulk"]) {
            if (
              a === b ||
              (!after && (b !== "daily 08" || at !== "11:40")) ||
              (beside && at === "22:00")
            )
              continue;
            await truncateAllTables(prisma);
            const rest: Plan[] = beside ? [{ key: "B", time: "21:00" }] : [];
            const j = new Journey("P35");
            await j.start("2026-07-01 00:00", [before, ...rest]);
            await prisma.session.updateMany({
              data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
            });
            for (let d = 1; d < 8; d++) {
              if (
                before.every === 7 || before.days
                  ? d === 1
                  : before.every === 3
                    ? d === 2 || d === 5
                    : before.every === 2
                      ? d % 2 === 0
                      : true
              )
                await j.take(`2026-07-0${d} 08:00`, {
                  named: `2026-07-0${d} 08:00`,
                });
              if (beside)
                await j.take(`2026-07-0${d} 21:00`, {
                  named: `2026-07-0${d} 21:00`,
                });
            }
            await j.see("2026-07-08 08:05");
            await j.see("2026-07-08 11:30");
            if (after)
              await j.med(
                `2026-07-08 ${at}`,
                { schedules: [after, ...rest].map(wire) },
                a,
              );
            if (beside)
              await j.take("2026-07-08 21:00", { named: "2026-07-08 21:00" });
            const old =
              after &&
              (!before.every ||
                (["daily 18", "daily 20"].includes(a) && `${after.time}` > at))
                ? `07-08 ${after.time}`
                : "07-08 08:00";
            const iso = (t: string) => j.t(`2026-${t}`).toISOString();
            const sent: string[] = [];
            for (const t of [
              "12:10",
              "15:00",
              "18:10",
              "20:10",
              "22:10",
              "23:30",
            ]) {
              if (t > at) {
                const s = await j.see(`2026-07-08 ${t}`);
                if (s.sent) sent.push(`${t} ${s.sent}`);
              }
            }
            const read = async (when: string) => {
              const s = await j.see(when);
              const now = new Date(+j.t(when));
              const h: any = await callRoute(
                historyGET as any,
                {
                  method: "GET",
                  route: "/api/medications/{id}/dose-history",
                  params: { id: j.id },
                  auth: j.auth,
                  query: { from: iso("07-07 22:30"), to: iso("07-10 00:00") },
                } as any,
              );
              const row = (h.data?.rows ?? []).filter(
                (r: any) => j.f(r.at) === old,
              );
              const dash: any = await buildMedsTodayBlock(
                prisma as any,
                j.userId,
                j.tz,
                now,
              );
              const lock = (await openActivityDoses(j.userId, now)).map(
                (d: any) => j.f(d.resolved.slotInstant),
              );
              const badge = (await loadNavCounts(j.userId, j.tz, now)).dosesDue;
              return {
                s,
                hist: row.map((r: any) => r.state).join("+") || "none",
                dash:
                  (dash.dueCandidates ?? [])
                    .map((d: any) => j.f(d.dueAt))
                    .join(",") || "-",
                lock: lock.join(",") || "-",
                badge,
              };
            };
            const bad: string[] = [];
            const text: string[] = [];
            for (const t of [
              "2026-07-09 00:10",
              "2026-07-09 06:30",
              "2026-07-09 09:10",
              "2026-07-09 16:30",
            ]) {
              const r = await read(t);
              if (r.hist !== "missed")
                bad.push(`HISTORY SAYS ${r.hist} ${t.slice(8)}`);
              if (r.s.list.endsWith(old)) bad.push(`LIST ASKS ${t.slice(8)}`);
              if (r.s.card.startsWith(old) && !r.s.card.endsWith("missed"))
                bad.push(`CARD ${r.s.card} ${t.slice(8)}`);
              if (r.dash.includes(old))
                bad.push(`DASHBOARD ASKS ${t.slice(8)}`);
              if (r.lock.includes(old)) bad.push(`LOCK SCREEN ${t.slice(8)}`);
              if (r.s.sent.includes(`@${old}`))
                bad.push(`REMINDED ${t.slice(8)} ${r.s.sent}`);
              text.push(
                `${t.slice(8)} list ${r.s.list.slice(4)} card ${r.s.card} today ${r.s.today || "-"} history ${r.hist} dashboard ${r.dash} lock ${r.lock} badge ${r.badge} counts ${r.s.adh}`,
              );
            }
            const pre = await read("2026-07-09 16:40");
            const own = {
              takenAt: iso(
                entry === "page, on the minute" ? old : "07-08 21:45",
              ),
              scheduledFor: iso(old),
            };
            let answer = "";
            if (entry === "bulk") {
              j.at("2026-07-09 16:45");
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
                        idempotencyKey: `g35-key-${++n}`,
                        ...own,
                      },
                    ],
                  },
                } as any,
              );
              answer = `${r.status} ${r.data?.entries?.[0]?.status}`;
            } else {
              const id = await j.take("2026-07-09 16:45", {
                named: `2026-${old}`,
                taken:
                  entry === "page, on the minute"
                    ? `2026-${old}`
                    : "2026-07-08 21:45",
              });
              answer = id ? "stored" : "refused";
            }
            const post = await read("2026-07-09 16:50");
            const [x, y] = [pre, post].map((r) =>
              r.s.adh.split("/").map(Number),
            ) as [number[], number[]];
            if (post.hist !== "taken")
              bad.push(`ENTERED BY HAND, HISTORY SAYS ${post.hist}`);
            if (y[0] !== x[0]! + 1 || y[1] !== x[1]! - 1)
              bad.push(`COUNTS ${pre.s.adh} TO ${post.s.adh}`);
            if (
              post.s.list !== pre.s.list ||
              post.s.today !== pre.s.today ||
              post.s.card !== pre.s.card
            )
              bad.push("TODAY'S DOSE CHANGED");
            if (post.s.extra) bad.push(`EXTRA ${post.s.extra}`);
            appendFileSync(
              OUT,
              `${bad.join("+") || "ok"} | ${b}${beside ? " beside 21:00" : ""} to ${a} at ${at} | old dose ${old} | ${entry} ${answer} | sent on the day ${sent.join("; ") || "-"} | ${text.join(" ;; ")} | then list ${post.s.list.slice(4)} card ${post.s.card} today ${post.s.today} (before ${pre.s.list.slice(4)} ${pre.s.card} ${pre.s.today})\n`,
            );
          }
}, 3_000_000);
