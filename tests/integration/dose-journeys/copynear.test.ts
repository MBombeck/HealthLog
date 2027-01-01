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
import { makeGrant, makeSession, makeUser } from "../../kit/factories";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { GET as listGET } from "@/app/api/medications/route";
import { Journey } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const list = async (j: Journey) => {
  const l: any = await callRoute(
    listGET as any,
    { method: "GET", route: "/api/medications", auth: j.auth } as any,
  );
  return j.f((l.data as any[])[0]?.nextDueAt);
};
const rowsOf = async (j: Journey, from: string) =>
  (
    await getPrismaClient().medicationIntakeEvent.findMany({
      where: {
        medicationId: j.id,
        deletedAt: null,
        OR: [{ takenAt: { gte: j.t(from) } }, { skipped: true }],
      },
      orderBy: [{ scheduledFor: "asc" }, { createdAt: "asc" }],
    })
  )
    .map(
      (r) =>
        `${j.f(r.scheduledFor).slice(6)}${r.skipped ? " skip" : ` taken ${j.f(r.takenAt).slice(6)}`}${r.externalId ? " joined" : ""}`,
    )
    .join(", ");
/** The first dose taken late, by its name; the same tablet logged in Apple Health; a second dose still open beside it. */
it("the copy of a late take beside another open dose", async () => {
  const log: string[] = [];
  let n = 0;
  const sets: [string, any[], string, string][] = [
    [
      "two fixed",
      [
        { key: "A", time: "08:00" },
        { key: "B", time: "09:00" },
      ],
      "08:00",
      "09:00",
    ],
    ["twice a day", [{ key: "A", time: ["08:00", "10:00"] }], "08:00", "10:00"],
    [
      "fixed and weekly",
      [
        { key: "A", time: "08:00" },
        { key: "W", time: "09:00", every: 7 },
      ],
      "08:00",
      "09:00",
    ],
    [
      "weekly and fixed",
      [
        { key: "W", time: "08:00", every: 7 },
        { key: "A", time: "09:00" },
      ],
      "08:00",
      "09:00",
    ],
    [
      "two weekly",
      [
        { key: "W", time: "08:00", every: 7 },
        { key: "X", time: "09:00", every: 7 },
      ],
      "08:00",
      "09:00",
    ],
    [
      "two weekly, evening first",
      [
        { key: "W", time: "20:00", every: 7 },
        { key: "X", time: "09:00", every: 7 },
      ],
      "09:00",
      "20:00",
    ],
  ];
  for (const [set, plans, first, second] of sets)
    for (const late of [-20, 5, 58, 72, 130, 300])
      for (const gap of [0, 2, 4, 8, 20])
        for (const way of ["page", "batch"])
          for (const names of [false, true]) {
            const j = new Journey(`CN ${set} ${late} ${gap} ${way} ${names}`);
            await j.start("2026-07-01 00:00", plans, {
              externalSource: "APPLE_HEALTH",
              externalId: `cn-${n}`,
            });
            const times = plans.flatMap((p) =>
              [p.time].flat().map((t: string) => ({ t, every: p.every })),
            );
            for (const { t, every } of times)
              for (const d of every ? ["01"] : ["06", "07"])
                await j.take(`2026-07-${d} ${t}`, {
                  named: `2026-07-${d} ${t}`,
                });
            const base = j.t(`2026-07-08 ${first}`).getTime(),
              other = j.t(`2026-07-08 ${second}`).getTime();
            const at = base + late * 60_000;
            if (at > other + 200 * 60_000) continue;
            vi.setSystemTime(at);
            const iso = new Date(at).toISOString(),
              slot = new Date(base).toISOString();
            if (way === "page")
              await callRoute(
                intakePOST as any,
                {
                  method: "POST",
                  route: "/api/medications/{id}/intake",
                  params: { id: j.id },
                  auth: j.auth,
                  headers: { "idempotency-key": `copy-near-${++n}` },
                  body: { skipped: false, takenAt: iso, scheduledFor: slot },
                } as any,
              );
            else
              await callRoute(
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
                        idempotencyKey: `copy-near-${++n}`,
                        takenAt: iso,
                        scheduledFor: slot,
                      },
                    ],
                  },
                } as any,
              );
            vi.setSystemTime(at + 25 * 60_000);
            const c = new Date(at + gap * 60_000).toISOString();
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
                      externalId: `hk-near-${n}`,
                      source: "APPLE_HEALTH",
                      takenAt: c,
                      scheduledFor: names ? slot : c,
                    },
                  ],
                },
              } as any,
            );
            vi.setSystemTime(Math.max(other, at + 25 * 60_000) + 10 * 60_000);
            const open = await list(j);
            const rows = await rowsOf(j, "2026-07-08 00:00");
            const isOpen = open.endsWith(second) && open.startsWith("07-08");
            log.push(
              `${isOpen ? "ok  " : "GONE"} | ${set} | taken ${late} min after | copy ${gap} min later | ${way} | ${names ? "names the dose" : "own time"} | ${r.data?.entries?.[0]?.status} | next ${open} | ${rows}`,
            );
          }
  mkdirSync("journeys-out", { recursive: true });
  writeFileSync("journeys-out/CN.txt", log.join("\n") + "\n");
  expect(log.length).toBeGreaterThan(500);
}, 1_800_000);
/** A skip that names a recorded dose of an as-needed medication. */
it("a skip of a dose taken as needed", async () => {
  const log: string[] = [];
  let n = 0;
  const prisma = getPrismaClient();
  const kinds: [string, any[], any][] = [
    ["as needed", [], { asNeeded: true }],
    ["only an as-needed plan", [{ key: "N", time: "09:00", prn: true }], {}],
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
    for (const who of ["owner", "MANAGE", "WRITE"] as const)
      for (const way of ["page", "batch"])
        for (const doses of [1, 2])
          for (const off of [0, 1, 30]) {
            const j = new Journey(`SN ${kind} ${who} ${way} ${doses} ${off}`);
            await j.start("2026-07-08 00:00", plans, over);
            const at = j.t("2026-07-08 14:00");
            vi.setSystemTime(at);
            for (let k = 0; k < doses; k++)
              await callRoute(
                intakePOST as any,
                {
                  method: "POST",
                  route: "/api/medications/{id}/intake",
                  params: { id: j.id },
                  auth: j.auth,
                  headers: { "idempotency-key": `skip-named-${++n}` },
                  body: {
                    skipped: false,
                    takenAt: new Date(+at + k * 60_000).toISOString(),
                  },
                } as any,
              );
            let auth = j.auth,
              headers: Record<string, string> = {};
            if (who !== "owner") {
              const o = await prisma.user.findUniqueOrThrow({
                where: { id: j.userId },
              });
              const g = await makeUser({ timezone: "UTC" });
              await makeGrant(o as any, g, { access: who });
              auth = await makeSession(g);
              const s = await prisma.session.update({
                where: { id: auth.sessionId },
                data: { actingAsUserId: j.userId },
              });
              headers = {
                "x-healthlog-record-epoch": String(s.recordEpoch),
                "x-healthlog-record-scope": j.userId,
              };
            }
            vi.setSystemTime(+at + 40 * 60_000);
            const slot = new Date(+at + off * 60_000).toISOString();
            const r: any =
              way === "page"
                ? await callRoute(
                    intakePOST as any,
                    {
                      method: "POST",
                      route: "/api/medications/{id}/intake",
                      params: { id: j.id },
                      auth,
                      headers: {
                        ...headers,
                        "idempotency-key": `skip-named-${++n}`,
                      },
                      body: { skipped: true, scheduledFor: slot },
                    } as any,
                  )
                : await callRoute(
                    bulkPOST as any,
                    {
                      method: "POST",
                      route: "/api/medications/intake/bulk",
                      auth,
                      headers,
                      body: {
                        entries: [
                          {
                            medicationId: j.id,
                            skipped: true,
                            idempotencyKey: `skip-named-${++n}`,
                            scheduledFor: slot,
                          },
                        ],
                      },
                    } as any,
                  );
            log.push(
              `${kind} | ${who} | ${way} | ${doses} taken | skip names ${off} min | ${r.status} ${r.data?.entries?.[0]?.status ?? ""} | ${await rowsOf(j, "2026-07-08 00:00")}`,
            );
          }
  mkdirSync("journeys-out", { recursive: true });
  writeFileSync("journeys-out/SN.txt", log.join("\n") + "\n");
  expect(log.length).toBe(144);
}, 1_800_000);
