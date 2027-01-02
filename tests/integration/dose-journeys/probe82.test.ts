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
it("card and then list", async () => {
  const OUT = `${process.cwd()}/journeys-out/X82-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const two = (x: number) => String(x).padStart(2, "0");
  const day = (d: number, t: string) => `2026-07-${two(d)} ${t}`;
  const phone = async (j: Journey, at: string, name: string) => {
    vi.setSystemTime(j.t(at));
    const r = await callRoute(
      bulkPOST as any,
      {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth: j.auth,
        body: {
          entries: [
            {
              medicationId: j.id,
              scheduledFor: j.t(name).toISOString(),
              takenAt: j.t(at).toISOString(),
              idempotencyKey: `x82-${n}-${at}-${name}`,
            },
          ],
        },
      } as any,
    );
    return `${r.status}:${JSON.stringify((r as any).body?.data ?? (r as any).json?.data ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1] ?? "?"}`;
  };
  for (const [from, to, after] of [
    [1, 2, 2],
    [1, 2, 3],
    [1, 2, 4],
    [1, 3, 3],
    [1, 3, 4],
    [1, 7, 7],
  ] as const)
    for (const order of ["card, old list", "list, old card", "card, new list"])
      for (const gap of [1, 30, 119, 125, 300, 720])
        for (const way of ["page", "phone"]) {
          const j = new Journey(`x82-${++n}`);
          await j.start(day(1, "00:00"), [
            { key: "A", time: "09:00", every: from },
          ]);
          await j.take(day(1, "09:00"), { named: day(1, "09:00") });
          const c = 1 + from;
          await j.med(day(c, "12:00"), {
            schedules: [wire({ key: "A", time: "09:00", every: to })],
          });
          for (let d = c + 1; d <= c + after; d++)
            await j.nightly(day(d, "03:30"));
          const at = (m: number) => {
            const t = 600 + m;
            return day(c + after, `${two(Math.floor(t / 60))}:${two(t % 60)}`);
          };
          const s: any = await j.see(at(0));
          const list = `2026-${s.list.slice(4).trim()}`;
          const card = `2026-${String(s.card).slice(0, 11)}`;
          const go: string[] = [];
          const tap = async (when: string, name: string) => {
            try {
              go.push(
                way === "phone"
                  ? await phone(j, when, name)
                  : `page ${(await j.take(when, { named: name })) ? "ok" : "-"}`,
              );
            } catch (e) {
              go.push(`ERROR ${String(e).slice(0, 90)}`);
            }
          };
          await tap(at(0), order.startsWith("card") ? card : list);
          const m: any = await j.see(at(Math.min(gap, 1)));
          const fresh = `2026-${m.list.slice(4).trim()}`;
          if (order === "card, new list") {
            if (fresh <= at(gap)) await tap(at(gap), fresh);
            else go.push("list asks nothing");
          } else await tap(at(gap), order === "card, old list" ? list : card);
          const e: any = await j.see(at(gap + 3));
          const rows = (
            await prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                deletedAt: null,
                takenAt: { not: null },
              },
              orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
            })
          )
            .slice(1)
            .map((x) => `${j.f(x.scheduledFor)}@${j.f(x.takenAt)}`);
          appendFileSync(
            OUT,
            `${from} to ${to} +${after} d | ${list === card ? "same" : "differ"} | ${order} | ${gap} min | ${way} | list ${list.slice(5)} card ${card.slice(5)} | ${go.join(" , ")} | stored ${rows.length}: ${rows.join(", ")} | next ${e.list.slice(4)} ${e.card}\n`,
          );
        }
}, 2_400_000);
