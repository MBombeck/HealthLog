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
/** A second take without a name: within two hours the same one, later an extra dose, never dropped. */
it("second take", async () => {
  const OUT = `${process.cwd()}/journeys-out/A2.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const sets: [string, Plan[]][] = [
    ["daily", [{ key: "A", time: "08:00" }]],
    ["08:00 and 20:00", [{ key: "A", time: ["08:00", "20:00"] }]],
    ["Wednesdays", [{ key: "A", time: "08:00", days: "WE" }]],
    ["every day after the last", [{ key: "A", time: "08:00", every: 1 }]],
    ["every 3", [{ key: "A", time: "08:00", every: 3 }]],
    ["every 7", [{ key: "A", time: "08:00", every: 7 }]],
    [
      "every 7 and daily 20:00",
      [
        { key: "A", time: "08:00", every: 7 },
        { key: "B", time: "20:00" },
      ],
    ],
    [
      "Wednesdays and daily 20:00",
      [
        { key: "A", time: "08:00", days: "WE" },
        { key: "B", time: "20:00" },
      ],
    ],
    [
      "daily and every 7 at 12:00",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "12:00", every: 7 },
      ],
    ],
  ];
  for (const [name, plans] of sets)
    for (const mins of [1, 30, 119, 121, 180, 270, 360, 1440, 4320, 7200])
      for (const way of ["page", "batch", "page, no time"]) {
        await truncateAllTables(prisma);
        const j = new Journey("P18");
        await j.start("2026-07-01 00:00", plans);
        await prisma.session.updateMany({
          data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
        });
        await j.take("2026-07-01 08:00", { named: "2026-07-01 08:00" });
        const t0 = +j.t("2026-07-08 08:00");
        await j.see("2026-07-08 07:30");
        await j.take("2026-07-08 08:00", { named: "2026-07-08 08:00" });
        const count = () =>
          prisma.medicationIntakeEvent.count({
            where: {
              medicationId: j.id,
              takenAt: { not: null },
              deletedAt: null,
            },
          });
        const n0 = await count();
        const at = t0 + mins * 60_000;
        vi.setSystemTime(at);
        const iso = new Date(at).toISOString();
        const key = `a18-key-${++n}`;
        const r: any =
          way === "batch"
            ? await callRoute(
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
                      },
                    ],
                  },
                } as any,
              )
            : await callRoute(
                intakePOST as any,
                {
                  method: "POST",
                  route: "/api/medications/{id}/intake",
                  params: { id: j.id },
                  auth: j.auth,
                  headers: { "idempotency-key": key },
                  body: {
                    skipped: false,
                    ...(way === "page" && { takenAt: iso }),
                  },
                } as any,
              );
        const got = (await count()) - n0;
        const want = mins <= 120 ? 0 : 1;
        const rows = await prisma.medicationIntakeEvent.findMany({
          where: {
            medicationId: j.id,
            takenAt: { not: null },
            deletedAt: null,
          },
          orderBy: { takenAt: "desc" },
          take: 1,
        });
        appendFileSync(
          OUT,
          `${got === want ? "ok" : got < want ? "DROPPED" : "TWICE"} | ${name} | ${mins} min later | ${way} | stored ${got} of ${want} on ${j.f(rows[0]?.scheduledFor)} ${rows[0]?.attributionSource} | ${r.status}${r.data?.alreadyTaken ? " already" : ""} ${r.data?.entries?.[0]?.status ?? ""}\n`,
        );
      }
}, 3_000_000);
