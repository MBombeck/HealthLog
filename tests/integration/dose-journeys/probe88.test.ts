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
it("refused pin, then the name alone", async () => {
  const OUT = `${process.cwd()}/journeys-out/X88-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const two = (x: number) => String(x).padStart(2, "0");
  const day = (d: number, t: string) => `2026-07-${two(d)} ${t}`;
  for (const every of [1, 3])
    for (const [was, is] of [
      ["20:00", "19:00"],
      ["09:00", "12:00"],
      ["09:00", "18:00"],
    ] as const)
      for (const after of [0, 1, 3])
        for (const kind of ["take", "taken before the change", "skip"])
          for (const [order, gap, key] of [
            ["old", 0, "same"],
            ["old", 0, "other"],
            ["new, old", 1, "same"],
            ["new, old", 125, "same"],
            ["new, old", 300, "same"],
            ["old, new", 1, "same"],
            ["old, new", 125, "same"],
            ["old, new", 300, "same"],
          ] as const) {
            const j = new Journey(`x88-${++n}`);
            await j.start(day(1, "00:00"), [{ key: "A", time: was, every }]);
            await j.take(day(1, was), { named: day(1, was) });
            const c = 1 + every;
            await j.med(day(c, "22:00"), {
              schedules: [wire({ key: "A", time: is, every })],
            });
            for (let d = c + 1; d <= c + after; d++)
              await j.nightly(day(d, "03:30"));
            const at = (m: number) => {
              const t = (after === 0 ? 22 * 60 + 5 : 600) + m;
              return day(
                c + after + Math.floor(t / 1440),
                `${two(Math.floor((t % 1440) / 60))}:${two(t % 60)}`,
              );
            };
            const s: any = await j.see(at(0));
            const fresh = `2026-${s.list.slice(4).trim()}`;
            const old = day(c, was);
            const go: string[] = [];
            let k = 0;
            const send = async (
              when: string,
              name: string,
              pin: boolean,
              idempotencyKey: string,
            ) => {
              vi.setSystemTime(j.t(when));
              const taken =
                kind === "taken before the change" && name === old
                  ? day(c, "21:00")
                  : when;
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
                        scheduledFor: j.t(name).toISOString(),
                        ...(pin &&
                          kind !== "skip" && {
                            forceSlotInstant: j.t(name).toISOString(),
                          }),
                        ...(kind === "skip"
                          ? { skipped: true }
                          : { takenAt: j.t(taken).toISOString() }),
                        idempotencyKey,
                      },
                    ],
                  },
                } as any,
              );
              const e = JSON.stringify(r.data ?? r.body?.data ?? r.error ?? "");
              return `${r.status}:${e.match(/"status":"([a-zA-Z_]+)"/)?.[1] ?? e.slice(0, 80)}${e.match(/"reason":"([a-zA-Z_.]+)"/)?.[1] ? "/" + e.match(/"reason":"([a-zA-Z_.]+)"/)![1] : ""}`;
            };
            const tap = async (when: string, name: string) => {
              const id = `x88-${n}-${++k}`;
              try {
                const first = await send(when, name, true, id);
                go.push(first);
                if (/force_slot/.test(first))
                  go.push(
                    `by name ${await send(when, name, false, key === "same" ? id : id + "b")}`,
                  );
              } catch (e) {
                go.push(`ERROR ${String(e).slice(0, 90)}`);
              }
            };
            const names =
              order === "old"
                ? [old]
                : order === "new, old"
                  ? [fresh, old]
                  : [old, fresh];
            await tap(at(0), names[0]!);
            if (names[1]) await tap(at(gap), names[1]);
            const e: any = await j.see(at(gap + 3));
            const rows = (
              await prisma.medicationIntakeEvent.findMany({
                where: {
                  medicationId: j.id,
                  deletedAt: null,
                  OR: [{ takenAt: { not: null } }, { skipped: true }],
                },
                orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
              })
            )
              .slice(1)
              .map(
                (x) =>
                  `${j.f(x.scheduledFor)}${x.skipped ? "S" : "@" + j.f(x.takenAt)}`,
              );
            appendFileSync(
              OUT,
              `every ${every} | ${was} to ${is} | +${after} d | ${order} | ${gap} min | ${kind} ${key} | list ${fresh.slice(5)} | ${go.join(" , ")} | stored ${rows.length}: ${rows.join(", ")} | next ${e.list.slice(4)} ${e.card} missed ${e.missed}\n`,
            );
          }
}, 2_400_000);
