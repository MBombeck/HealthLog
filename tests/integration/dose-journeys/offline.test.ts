import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
import { mkdirSync, writeFileSync } from "node:fs";
import { getPrismaClient, truncateAllTables } from "../setup";
import { callRoute } from "../../kit/call-route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { readTodayIntakes } from "@/lib/medications/intake-today";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const P = (time: string | string[], o: Partial<Plan> = {}): Plan =>
  ({ key: "D", time, ...o }) as Plan;
const d = (n: number) =>
  new Date(Date.UTC(2026, 6, n, 12)).toISOString().slice(0, 10);
const DAY = 8;
/** A dose is answered on a phone without a connection at 09:10 and sent hours later, by every way a phone has. */
const ways = [
  "single route",
  "single route, pinned",
  "batch",
  "today row",
  "skip, single route",
  "skip, batch",
] as const;
const meanwhile = [
  "nothing",
  "taken on the web before",
  "taken on the web after",
  "skipped on the web",
  "taken and undone on the web",
  "own time changed",
  "other thing changed",
  "closed as missed overnight",
  "sent twice",
  "extra taken on the web",
] as const;
const sets: [string, Plan[], Plan[], Plan[]][] = [
  ["daily", [P("09:00")], [P("10:00")], [{ ...P("09:00"), units: 2 } as any]],
  [
    "twice a day",
    [P(["09:00", "20:00"])],
    [P(["10:00", "20:00"])],
    [P(["09:00", "21:00"])],
  ],
  [
    "weekly",
    [P("09:00", { every: 7 })],
    [P("10:00", { every: 7 })],
    [{ ...P("09:00", { every: 7 }), units: 2 } as any],
  ],
  [
    "Wednesdays",
    [P("09:00", { days: "WE" })],
    [P("10:00", { days: "WE" })],
    [{ ...P("09:00", { days: "WE" }), units: 2 } as any],
  ],
  [
    "weekly+daily",
    [P("09:00", { every: 7 }), P("20:00", { key: "E" })],
    [P("10:00", { every: 7 }), P("20:00", { key: "E" })],
    [P("09:00", { every: 7 }), P("21:00", { key: "E" })],
  ],
  [
    "daily+weekly",
    [P("09:00"), P("20:00", { key: "W", every: 7 })],
    [P("10:00"), P("20:00", { key: "W", every: 7 })],
    [P("09:00"), P("21:00", { key: "W", every: 7 })],
  ],
  [
    "two weekly",
    [P("09:00", { every: 7 }), P("20:00", { key: "W", every: 7 })],
    [P("10:00", { every: 7 }), P("20:00", { key: "W", every: 7 })],
    [P("09:00", { every: 7 }), P("21:00", { key: "W", every: 7 })],
  ],
];
for (const [cn, ps, own, other] of sets)
  it(`a dose sent late, ${cn}`, async () => {
    const log: string[] = [];
    const prisma = getPrismaClient();
    let n = 0;
    for (const way of ways)
      for (const mw of meanwhile)
        for (const sent of [`${d(DAY)} 13:00`, `${d(DAY + 1)} 08:00`]) {
          if (mw === "closed as missed overnight" && sent.startsWith(d(DAY)))
            continue;
          const j = new Journey(`OF ${cn} ${way} ${mw} ${sent.slice(8)}`);
          await j.start(`${d(1)} 00:00`, ps);
          for (let k = 1; k < DAY; k++)
            for (const p of ps)
              for (const t of [p.time].flat())
                if (
                  (!p.every || (k - 1) % p.every === 0) &&
                  (!p.days || k === 1)
                )
                  await j.take(`${d(k)} ${t}`, { named: `${d(k)} ${t}` });
          const slot = `${d(DAY)} 09:00`;
          const taken = `${d(DAY)} 09:10`;
          j.at(taken);
          const row: any = (
            await readTodayIntakes({ userId: j.userId, userTz: j.tz } as any)
          ).find(
            (r: any) =>
              +new Date(r.scheduledAt ?? r.scheduledFor) === +j.t(slot),
          );
          await getPrismaClient().session.updateMany({
            data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
          });
          if (mw === "taken on the web before")
            await j.take(`${d(DAY)} 09:05`, { named: slot });
          if (mw === "taken on the web after")
            await j.take(`${d(DAY)} 11:00`, { named: slot });
          if (mw === "skipped on the web")
            await j.take(`${d(DAY)} 11:00`, { named: slot, skip: true });
          if (mw === "taken and undone on the web") {
            const id = await j.take(`${d(DAY)} 11:00`, { named: slot });
            await j.del(`${d(DAY)} 11:05`, id);
          }
          if (mw === "own time changed")
            await j.med(
              `${d(DAY)} 11:00`,
              { schedules: own.map((p) => wire(p)) },
              "own time",
            );
          if (mw === "other thing changed")
            await j.med(
              `${d(DAY)} 11:00`,
              { schedules: other.map((p) => wire(p)) },
              "other",
            );
          if (mw === "closed as missed overnight")
            await j.nightly(`${d(DAY + 1)} 03:00`);
          if (mw === "extra taken on the web")
            await j.take(`${d(DAY)} 11:30`, { extra: true });
          const before = await prisma.medicationIntakeEvent.findMany({
            where: {
              medicationId: j.id,
              deletedAt: null,
              takenAt: { gte: j.t(`${d(DAY)} 00:00`) },
            },
          });
          const key = `off-${++n}`;
          const skip = way.startsWith("skip");
          let r: any = null;
          for (let k = 0; k < (mw === "sent twice" ? 2 : 1); k++) {
            j.at(k ? sent.replace(/.$/, "4") : sent);
            const t = j.t(taken).toISOString(),
              s = j.t(slot).toISOString();
            if (way === "batch" || way === "skip, batch")
              r = await callRoute(
                bulkPOST as any,
                {
                  method: "POST",
                  route: "/api/medications/intake/bulk",
                  auth: j.auth,
                  body: {
                    entries: [
                      {
                        medicationId: j.id,
                        idempotencyKey: key,
                        skipped: skip,
                        scheduledFor: s,
                        ...(!skip && { takenAt: t }),
                      },
                    ],
                  },
                } as any,
              );
            else if (way === "today row") {
              if (!row?.id) {
                r = { status: 0, error: "no row" };
                break;
              }
              r = await callRoute(
                statusPOST as any,
                {
                  method: "POST",
                  route: "/api/medications/intake",
                  auth: j.auth,
                  headers: { "idempotency-key": key },
                  body: { intakeId: row.id, status: "taken", takenAt: t },
                } as any,
              );
            } else
              r = await callRoute(
                intakePOST as any,
                {
                  method: "POST",
                  route: "/api/medications/{id}/intake",
                  params: { id: j.id },
                  auth: j.auth,
                  headers: { "idempotency-key": key },
                  body: {
                    skipped: skip,
                    idempotencyKey: key,
                    ...(!skip && { takenAt: t }),
                    ...(way.includes("pinned")
                      ? { forceSlotInstant: s }
                      : { scheduledFor: s }),
                  },
                } as any,
              );
          }
          const e = r.data?.entries?.[0];
          const answer =
            r.status === 0
              ? "no row"
              : `${r.status}${e ? ` ${e.status}${e.reason ? ` ${e.reason}` : ""}` : ""}${r.data?.alreadyTaken ? " already" : ""}${r.status > 299 ? ` ${String(r.error).slice(0, 70)}` : ""}`;
          const rows = await prisma.medicationIntakeEvent.findMany({
            where: {
              medicationId: j.id,
              deletedAt: null,
              OR: [
                { takenAt: { gte: j.t(`${d(DAY)} 00:00`) } },
                { skipped: true },
              ],
            },
            orderBy: { scheduledFor: "asc" },
          });
          const at = sent.startsWith(d(DAY))
            ? `${d(DAY)} 13:30`
            : `${d(DAY + 1)} 08:30`;
          const see: any = await j.see(at);
          const asks = [see.list, see.card].some(
            (x: string) =>
              x.includes(slot.slice(5)) ||
              (mw === "own time changed" &&
                x.includes(`${slot.slice(5, 10)} 10:00`)),
          );
          const tablets = rows.filter((x) => x.takenAt && !x.skipped).length;
          const same = [
            "taken on the web before",
            "taken on the web after",
          ].includes(mw)
            ? 1
            : 0;
          const real =
            (skip ? 0 : 1) +
            (mw.startsWith("taken on the web") ? 1 : 0) +
            (mw === "extra taken on the web" ? 1 : 0) -
            (skip ? 0 : same);
          const verdict =
            r.status === 0
              ? "NO ROW"
              : tablets > real
                ? "COUNTED TWICE"
                : tablets < real
                  ? r.status > 299
                    ? "REFUSED"
                    : "DROPPED"
                  : asks
                    ? "ASKS AGAIN"
                    : "ok";
          log.push(
            `${verdict.padEnd(13)} | ${cn} | ${way} | ${mw} | sent ${sent.slice(5)} | ${answer} | before ${before.length} rows ${rows.map((x) => `${j.f(x.scheduledFor)}${x.skipped ? " skip" : ` taken ${j.f(x.takenAt)}`}`).join(", ")} | list ${see.list} today ${see.today}`,
          );
        }
    mkdirSync("journeys-out", { recursive: true });
    writeFileSync(
      `journeys-out/OFS-${cn.replace(/\W+/g, "-")}.txt`,
      log.join("\n") + "\n",
    );
    expect(log.length).toBe(114);
  }, 1_800_000);
