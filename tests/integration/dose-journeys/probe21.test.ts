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
/** What the first and the second take of an overdue dose every 3 days become. */
it("second take, overdue", async () => {
  const OUT = `${process.cwd()}/journeys-out/T21.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  for (const late of [0, 1, 2, 3, 4, 5, 8])
    for (const how of [
      "unnamed",
      "named by the open dose",
      "named by its own moment",
      "named by its own moment, batch",
    ])
      for (const mins of [1, 30, 119, 121, 180]) {
        await truncateAllTables(prisma);
        const j = new Journey("P21");
        await j.start("2026-07-01 00:00", [
          { key: "A", time: "08:00", every: 3 },
        ]);
        await prisma.session.updateMany({
          data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
        });
        await j.take("2026-07-01 08:00", { named: "2026-07-01 08:00" });
        const day = `2026-07-${String(4 + late).padStart(2, "0")}`;
        await j.see(`${day} 07:30`);
        const t0 = +j.t(`${day} 08:10`);
        const iso = (t: number) => new Date(t).toISOString();
        const s = iso(+j.t("2026-07-04 08:00"));
        const send = async (t: number, body: any, batch = false) => {
          vi.setSystemTime(t);
          const key = `t21-key-${++n}`;
          const r: any = batch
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
                        ...body,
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
                  body: { skipped: false, ...body },
                } as any,
              );
          return `${r.status}${r.data?.alreadyTaken ? " already" : ""}${r.error ? ` ${r.error}` : ""} ${r.data?.entries?.[0]?.status ?? ""}`;
        };
        const a = await send(
          t0,
          {
            takenAt: iso(t0),
            ...(how === "named by the open dose"
              ? { scheduledFor: s }
              : how === "unnamed"
                ? {}
                : { scheduledFor: iso(t0) }),
          },
          how.endsWith("batch"),
        );
        const show = async () =>
          (
            await prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                takenAt: { gt: j.t("2026-07-02 00:00") },
                deletedAt: null,
              },
              orderBy: { takenAt: "asc" },
            })
          ).map(
            (r) =>
              `${j.f(r.scheduledFor)}<-${j.f(r.takenAt)} ${r.attributionSource}`,
          );
        const one = await show();
        const list1 = (await j.see(`${day} 08:11`)).list;
        const b = await send(t0 + mins * 60_000, {
          takenAt: iso(t0 + mins * 60_000),
        });
        const two = await show();
        const want = mins <= 120 ? 1 : 2;
        appendFileSync(
          OUT,
          `${one.length !== 1 ? `FIRST ${one.length}` : two.length === want ? "ok" : two.length > want ? "TWICE" : "DROPPED"} | ${late} days late, ${how}, second ${mins} min later | ${a} | ${one.join("; ")} ${list1} | ${b} | ${two.join("; ")}\n`,
        );
      }
}, 3_000_000);
