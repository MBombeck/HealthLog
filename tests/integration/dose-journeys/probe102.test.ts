import { POST as pagePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { afterEach, beforeEach, it, vi } from "vitest";
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn().mockResolvedValue({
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
import { readTodayIntakes } from "@/lib/medications/intake-today";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
it("one dose tapped twice stays one, beside a second plan", async () => {
  const OUT = `${process.cwd()}/journeys-out/X102-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const day = (d: number, t: string) =>
    `2026-07-${String(d).padStart(2, "0")} ${t}`;
  const doors = ["row", "named", "page", "pinned"];
  // on time: both taps before anybody answers later; late: the dose was answered a dose later, and both taps come after that
  for (const every of [1, 7])
    for (const beside of [
      "alone",
      "fixed 09:05 taken",
      "fixed 09:05 open",
      "counted 09:05 taken",
    ])
      for (const state of ["on time", "late"])
        for (const gap of [0, 20, 90, 1800, 6600])
          for (const one of doors)
            for (const two of doors) {
              if (every === 7 && one !== two) continue;
              const j = new Journey(`x102-${++n}`);
              const go: string[] = [];
              const due = 1 + every;
              const B = beside !== "alone";
              try {
                await j.start(day(1, "00:00"), [
                  { key: "A", time: "09:00", every },
                  ...(B
                    ? [
                        {
                          key: "B",
                          time: "09:05",
                          ...(beside.startsWith("counted") && { every: 1 }),
                        },
                      ]
                    : []),
                ]);
                await j.take(day(1, "09:00"), { named: day(1, "09:00") });
                if (B)
                  await j.take(day(1, "09:05"), { named: day(1, "09:05") });
                await j.see(day(due, "09:01"));
                const row = await prisma.medicationIntakeEvent.findFirst({
                  where: {
                    medicationId: j.id,
                    scheduledFor: j.t(day(due, "09:00")),
                    deletedAt: null,
                  },
                });
                if (beside.endsWith("taken"))
                  await j.take(day(due, "09:05"), { named: day(due, "09:05") });
                const slot = j.t(day(due, "09:00"));
                if (state === "late") {
                  for (let d = due + 1; d <= due + every; d++)
                    await j.nightly(day(d, "03:30"));
                  await j.take(day(due + every, "11:30"), {
                    named: day(due, "09:00"),
                  });
                }
                const send = async (
                  how: string,
                  key: string,
                  taken: Date,
                ): Promise<void> => {
                  vi.setSystemTime(
                    state === "late"
                      ? +j.t(day(due + every, "12:10"))
                      : +taken + 1000,
                  );
                  let r: any;
                  if (how === "row") {
                    if (!row) {
                      go.push("no row");
                      return;
                    }
                    r = await callRoute(
                      statusPOST as any,
                      {
                        method: "POST",
                        route: "/api/medications/intake",
                        auth: j.auth,
                        headers: { "idempotency-key": key },
                        body: {
                          intakeId: row.id,
                          status: "taken",
                          takenAt: taken.toISOString(),
                        },
                      } as any,
                    );
                    go.push(
                      `row ${r.status}${r.data?.alreadyTaken ? " already" : ""}`,
                    );
                    return;
                  }
                  if (how === "page") {
                    r = await callRoute(
                      pagePOST as any,
                      {
                        method: "POST",
                        route: "/api/medications/{id}/intake",
                        params: { id: j.id },
                        auth: j.auth,
                        body: {
                          skipped: false,
                          scheduledFor: slot.toISOString(),
                          takenAt: taken.toISOString(),
                          idempotencyKey: key,
                        },
                      } as any,
                    );
                    go.push(
                      `page ${r.status}${r.data?.alreadyTaken ? " already" : ""}`,
                    );
                    return;
                  }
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
                            skipped: false,
                            scheduledFor: slot.toISOString(),
                            ...(how === "pinned" && {
                              forceSlotInstant: slot.toISOString(),
                            }),
                            takenAt: taken.toISOString(),
                            idempotencyKey: key,
                          },
                        ],
                      },
                    } as any,
                  );
                  go.push(
                    `${how} ${r.status}:${JSON.stringify(r.data ?? r.error ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1]}`,
                  );
                  if (
                    how === "pinned" &&
                    JSON.stringify(r.data ?? "").includes("force_slot")
                  )
                    await send("named", key, taken);
                };
                const first = +j.t(day(due, "09:05")) + 7000;
                await send(one, `x102-${n}-a`, new Date(first));
                await send(two, `x102-${n}-b`, new Date(first + gap * 1000));
                const rows = (
                  await prisma.medicationIntakeEvent.findMany({
                    where: {
                      medicationId: j.id,
                      deletedAt: null,
                      takenAt: { gte: j.t(day(due, "00:00")) },
                    },
                    orderBy: [{ takenAt: "asc" }],
                  })
                ).map((x) => `${j.f(x.scheduledFor)}@${j.f(x.takenAt)}`);
                const want =
                  1 +
                  (beside.endsWith("taken") ? 1 : 0) +
                  (state === "late" ? 1 : 0);
                appendFileSync(
                  OUT,
                  `${rows.length === want ? "ok" : rows.length > want ? "STORED TWICE" : "TAKE LOST"} | every ${every} | ${beside} | ${state} | ${gap} s | ${one} then ${two} | ${go.join(", ")} | ${rows.join(", ")}\n`,
                );
              } catch (e) {
                appendFileSync(
                  OUT,
                  `ERROR | every ${every} | ${beside} | ${state} | ${gap} | ${one} then ${two} | ${String(e).slice(0, 200)}\n`,
                );
              }
            }
}, 2_400_000);
