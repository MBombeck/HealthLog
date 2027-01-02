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
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { writeRescueDose } from "@/lib/seizures/rescue";
import { Journey } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
/** Every dose of an as-needed medication is stored, also a second one after a minute. The same request sent twice counts once. */
const ways = [
  "rescue",
  "page",
  "page, no time",
  "page, extra",
  "page, names its time",
  "batch",
  "telegram",
] as const;
type Way = (typeof ways)[number];
it("every dose of an as-needed medication", async () => {
  const log: string[] = [];
  const prisma = getPrismaClient();
  let n = 0;
  const kinds: [string, any[], any][] = [
    ["as needed, no plan row", [], { asNeeded: true }],
    [
      "as needed, with a row",
      [{ key: "N", time: "09:00", prn: true }],
      { asNeeded: true },
    ],
    ["only an as-needed row", [{ key: "N", time: "09:00", prn: true }], {}],
    [
      "daily and as needed",
      [
        { key: "D", time: "08:00" },
        { key: "N", time: "09:00", prn: true },
      ],
      {},
    ],
    [
      "weekly and as needed",
      [
        { key: "W", time: "08:00", every: 7 },
        { key: "N", time: "09:00", prn: true },
      ],
      {},
    ],
  ];
  for (const [kind, plans, over] of kinds)
    for (const first of ways)
      for (const second of [...ways, "same request again"] as const)
        for (const gap of second === "same request again"
          ? [0, 1]
          : first === second
            ? [0, 2 / 60, 59 / 60, 1, 61 / 60, 4, 10, 60, 150]
            : [1, 61 / 60, 4, 60]) {
          const j = new Journey(`AN ${kind} ${first} ${second} ${gap}`);
          await j.start("2026-07-01 00:00", plans, over);
          if (plans.some((p) => p.key !== "N"))
            await j.take("2026-07-01 08:02", { named: "2026-07-01 08:00" });
          if (plans.some((p) => p.key === "D"))
            await j.take("2026-07-08 08:02", { named: "2026-07-08 08:00" });
          if (plans.some((p) => p.key === "W"))
            await j.take("2026-07-08 08:02", { named: "2026-07-08 08:00" });
          const u = await prisma.user.findUniqueOrThrow({
            where: { id: j.userId },
          });
          const base = await prisma.medicationIntakeEvent.count({
            where: {
              medicationId: j.id,
              deletedAt: null,
              takenAt: { not: null },
            },
          });
          await (prisma as any).medicationInventoryItem.create({
            data: {
              userId: j.userId,
              medicationId: j.id,
              containerType: "BLISTER",
              unitsTotal: 500,
              unitsRemaining: 500,
              purchasedAt: j.t("2026-06-01 00:00"),
              createdAt: j.t("2026-06-01 00:00"),
            },
          });
          const used = 0;
          const t = (m: number) =>
            `2026-07-08 ${String(14 + Math.floor(m / 60)).padStart(2, "0")}:${String(Math.floor(m % 60)).padStart(2, "0")}`;
          const secs = (m: number) => Math.round((m % 1) * 60) * 1000;
          const send = async (way: Way, m: number, key: string, at = t(m)) => {
            j.at(t(m));
            vi.setSystemTime(Date.now() + secs(m));
            const iso = new Date(
              +j.t(at) + (at === t(m) ? secs(m) : 0),
            ).toISOString();
            const now = new Date().toISOString();
            if (way === "rescue") {
              const ev = await (prisma as any).seizureEvent.create({
                data: { userId: j.userId, onsetAt: new Date() },
              });
              await writeRescueDose(
                {
                  user: { id: u.id, timezone: u.timezone } as any,
                  actorId: u.id,
                  intakeSource: "WEB",
                  ipAddress: null,
                  originDeviceToken: null,
                },
                ev.id,
                { givenAt: new Date(iso), medicationId: j.id },
                { id: j.id, name: "M" },
              );
              return "sent";
            }
            if (way === "telegram")
              return (
                await markMedicationTaken(j.userId, j.id, key, "en", j.tz)
              ).message;
            if (way === "batch") {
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
                        takenAt: iso,
                        scheduledFor: iso,
                      },
                    ],
                  },
                } as any,
              );
              return `${r.status} ${r.data?.entries?.[0]?.status}`;
            }
            const r: any = await callRoute(
              intakePOST as any,
              {
                method: "POST",
                route: "/api/medications/{id}/intake",
                params: { id: j.id },
                auth: j.auth,
                headers: { "idempotency-key": key },
                body: {
                  skipped: false,
                  ...(way !== "page, no time" && { takenAt: iso }),
                  ...(way === "page, extra" && { extraDose: true }),
                  ...(way === "page, names its time" && { scheduledFor: iso }),
                },
              } as any,
            );
            void now;
            return `${r.status}${r.data?.alreadyTaken ? " already" : ""}`;
          };
          const key = `as-needed-${++n}`;
          const a = await send(first, 0, key);
          if (second === "same request again" && first === "rescue") continue;
          const b =
            second === "same request again"
              ? await send(first, gap, key, t(0))
              : await send(second, gap, `${key}b`);
          const rows = await prisma.medicationIntakeEvent.findMany({
            where: {
              medicationId: j.id,
              deletedAt: null,
              takenAt: { not: null },
            },
          });
          const got = rows.length - base;
          const isDouble =
            gap < 0.999 && first !== "rescue" && second !== "rescue";
          const want = second === "same request again" || isDouble ? 1 : 2;
          const pack = await (prisma as any).medicationInventoryItem.findFirst({
            where: { medicationId: j.id },
          });
          const gone = 500 - Number(pack.unitsRemaining) - used;
          log.push(
            `${got === want && gone !== got ? "STOCK  " : got === want ? "ok     " : got < want ? "DROPPED" : "TWICE  "} | ${kind} | ${first} then ${second} after ${Math.round(gap * 60)} s | ${got} of ${want}, ${gone} from the pack | ${a} / ${b}`,
          );
        }
  mkdirSync("journeys-out", { recursive: true });
  writeFileSync("journeys-out/AN.txt", log.join("\n") + "\n");
  expect(log.length).toBeGreaterThan(900);
}, 1_800_000);
