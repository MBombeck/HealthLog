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
import { makeGrant, makeSession, makeUser } from "../../kit/factories";
import { switchSessionTo } from "../setup";
import {
  DELETE as entryDELETE,
  PUT as entryPUT,
} from "@/app/api/medications/[id]/intake/[eventId]/route";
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
it("after a late take became an entry of its own", async () => {
  const OUT = `${process.cwd()}/journeys-out/X100-table.txt`;
  writeFileSync(OUT, "");
  const prisma = getPrismaClient();
  let n = 0;
  const day = (d: number, t: string) =>
    `2026-07-${String(d).padStart(2, "0")} ${t}`;
  for (const every of [1, 2, 7])
    for (const door of ["row", "named", "pinned"])
      for (const then of [
        "nothing",
        "take back",
        "other time",
        "skipped instead",
        "first take taken back",
        "by a guardian",
      ]) {
        const j = new Journey(`x100-${++n}`);
        const due = 1 + every;
        const go: string[] = [];
        try {
          await j.start(day(1, "00:00"), [{ key: "A", time: "09:00", every }]);
          const item = await prisma.medicationInventoryItem.create({
            data: {
              userId: j.userId,
              medicationId: j.id,
              unitsTotal: 30,
              unitsRemaining: 30,
            },
          });
          const stock = async () =>
            Number(
              (
                await prisma.medicationInventoryItem.findUniqueOrThrow({
                  where: { id: item.id },
                })
              ).unitsRemaining,
            );
          await j.take(day(1, "09:00"), { named: day(1, "09:00") });
          const s0 = await stock();
          await j.see(day(due, "09:04"));
          const row = await prisma.medicationIntakeEvent.findFirst({
            where: {
              medicationId: j.id,
              scheduledFor: j.t(day(due, "09:00")),
              deletedAt: null,
            },
          });
          for (let d = due + 1; d <= due + every; d++) {
            await j.nightly(day(d, "03:30"));
            await j.see(day(d, "08:00"));
          }
          const firstId = await j.take(day(due + every, "10:00"), {
            named: day(due, "09:00"),
          });
          const before: any = await j.see(day(due + every, "11:00"));
          const s1 = await stock();
          const slot = j.t(day(due, "09:00")),
            taken = j.t(day(due, "09:05"));
          let auth = j.auth;
          if (then === "by a guardian") {
            const g = await makeUser();
            await makeGrant({ id: j.userId }, g, { access: "WRITE" } as any);
            auth = await makeSession(g);
            await switchSessionTo(
              auth.sessionId ?? auth.session?.id ?? auth.id ?? auth.token,
              j.userId,
            );
          }
          let r: any, own: string | undefined;
          if (door === "row") {
            r = await callRoute(
              statusPOST as any,
              {
                method: "POST",
                route: "/api/medications/intake",
                auth,
                headers: { "idempotency-key": `x100-${n}` },
                body: {
                  intakeId: row!.id,
                  status: "taken",
                  takenAt: taken.toISOString(),
                },
              } as any,
            );
            own = r.data?.id;
            go.push(
              `${r.status}${r.data?.alreadyTaken ? " already" : ""}${r.status > 299 ? " " + JSON.stringify(r.error).slice(0, 90) : ""}`,
            );
          } else {
            for (const pin of door === "pinned" ? [true, false] : [false]) {
              if (
                !pin &&
                door === "pinned" &&
                !JSON.stringify(r.data ?? "").includes("force_slot")
              )
                break;
              r = await callRoute(
                bulkPOST as any,
                {
                  method: "POST",
                  route: "/api/medications/intake/bulk",
                  auth,
                  body: {
                    entries: [
                      {
                        medicationId: j.id,
                        skipped: false,
                        scheduledFor: slot.toISOString(),
                        ...(pin && {
                          forceSlotInstant: slot.toISOString(),
                        }),
                        takenAt: taken.toISOString(),
                        idempotencyKey: `x100-${n}`,
                      },
                    ],
                  },
                } as any,
              );
              go.push(
                `${r.status}:${JSON.stringify(r.data ?? r.error ?? "").match(/"status":"([a-zA-Z_]+)"/)?.[1] ?? JSON.stringify(r.error).slice(0, 90)}`,
              );
            }
          }
          const all = async () =>
            await prisma.medicationIntakeEvent.findMany({
              where: {
                medicationId: j.id,
                deletedAt: null,
                OR: [
                  { takenAt: { gte: j.t(day(due, "00:00")) } },
                  { skipped: true },
                ],
              },
              orderBy: [{ scheduledFor: "asc" }],
            });
          const found = (await all()).find(
            (x) => +(x.takenAt ?? 0) === +taken,
          )?.id;
          if (own && own !== found) go.push("answer names another entry");
          own = found;
          const s2 = await stock();
          const call = async (
            handler: any,
            method: string,
            id: string,
            body?: unknown,
          ) => {
            const x: any = await callRoute(handler, {
              method,
              route: "/api/medications/{id}/intake/{eventId}",
              params: { id: j.id, eventId: id },
              auth: j.auth,
              ...(body ? { body } : {}),
            } as any);
            go.push(
              `${method} ${x.status}${x.status > 299 ? " " + JSON.stringify(x.error).slice(0, 90) : ""}`,
            );
          };
          if (own && then === "take back")
            await call(entryDELETE, "DELETE", own);
          if (own && then === "other time")
            await call(entryPUT, "PUT", own, {
              takenAt: j.t(day(due, "09:20")).toISOString(),
            });
          if (own && then === "skipped instead")
            await call(entryPUT, "PUT", own, { skipped: true, takenAt: null });
          if (then === "first take taken back")
            await call(entryDELETE, "DELETE", firstId);
          const rows = (await all()).map(
            (x) =>
              `${j.f(x.scheduledFor)}${x.takenAt ? "@" + j.f(x.takenAt) : "S"}`,
          );
          const s3 = await stock();
          const e: any = await j.see(day(due + every, "11:10"));
          const held = `@${day(due + every, "10:00").slice(5)}`;
          const bad: string[] = [];
          if (
            then !== "first take taken back" &&
            !rows.some((x) => x.endsWith(held))
          )
            bad.push("FIRST TAKE GONE");
          if (!own && then !== "by a guardian") bad.push("TAKE LOST");
          if (then === "take back" && (rows.length !== 1 || s3 !== s1))
            bad.push("NOT TAKEN BACK");
          if (
            then === "other time" &&
            !(rows.length === 2 && rows.some((x) => x.endsWith("09:20")))
          )
            bad.push("NOT CORRECTED");
          if (own && s2 !== s1 - 1) bad.push("STOCK");
          if (
            ["nothing", "take back", "other time"].includes(then) &&
            e.list !== before.list
          )
            bad.push("NEXT DOSE MOVED");
          appendFileSync(
            OUT,
            `${bad.join("+") || "ok"} | every ${every} | ${door} | ${then} | ${go.join(", ")} | ${rows.join(", ")} | stock ${s0} ${s1} ${s2} ${s3} | list ${before.list.slice(4)} then ${e.list.slice(4)} | reminders ${before.sent || "-"} then ${e.sent || "-"}\n`,
          );
        } catch (e) {
          appendFileSync(
            OUT,
            `ERROR | every ${every} | ${door} | ${then} | ${go.join(", ")} | ${String(e).slice(0, 250)}\n`,
          );
        }
      }
}, 2_400_000);
