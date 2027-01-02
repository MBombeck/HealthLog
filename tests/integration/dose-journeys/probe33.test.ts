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
import { POST as ingestPOST } from "@/app/api/ingest/medication/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { hashToken } from "@/lib/auth/hmac";
import { Journey, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const OUT = `${process.cwd()}/journeys-out/S33.txt`;
const D = "2026-07-08";
let n = 0;
const kinds: [string, Plan[], any][] = [
  ["as needed", [], { asNeeded: true }],
  [
    "daily 08 and as needed",
    [
      { key: "A", time: "08:00" },
      { key: "N", time: "09:00", prn: true } as Plan,
    ],
    {},
  ],
  ["daily 08, taken", [{ key: "A", time: "08:00" }], {}],
  [
    "daily 08 beside every 7, both taken",
    [
      { key: "A", time: "08:00" },
      { key: "B", time: "09:00", every: 7 },
    ],
    {},
  ],
];
type Answer = {
  status: number;
  already: boolean;
  id: string | null;
  note: string;
};
async function open(plans: Plan[], over: any, last = true) {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const j = new Journey("P33");
  await j.start("2026-07-01 00:00", plans, over);
  await prisma.session.updateMany({
    data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
  });
  for (const p of plans)
    if (!p.prn)
      for (let d = 1; d <= (last ? 8 : 7); d += p.every ?? (p.days ? 7 : 1))
        await j.take(`2026-07-0${d} ${p.time}`, {
          named: `2026-07-0${d} ${p.time}`,
        });
  const token = `hlk_s33${j.id}`;
  await prisma.apiToken.create({
    data: {
      userId: j.userId,
      name: "s33",
      tokenHash: hashToken(token),
      permissions: ["medication:ingest", `medication:${j.id}:ingest`],
    },
  });
  const iso = (t: number) => new Date(t).toISOString();
  const page = async (
    at: number,
    now: number,
    body: any = {},
    key?: string,
  ): Promise<Answer> => {
    vi.setSystemTime(now);
    const r: any = await callRoute(
      intakePOST as any,
      {
        method: "POST",
        route: "/api/medications/{id}/intake",
        params: { id: j.id },
        auth: j.auth,
        ...(key && { headers: { "idempotency-key": key } }),
        body: { skipped: false, takenAt: iso(at), ...body },
      } as any,
    );
    return {
      status: r.status,
      already: !!r.data?.alreadyTaken,
      id: r.data?.id ?? null,
      note: `${r.status}${r.data?.alreadyTaken ? " already" : ""}`,
    };
  };
  const bulk = async (entries: any[], now: number): Promise<Answer[]> => {
    vi.setSystemTime(now);
    const r: any = await callRoute(
      bulkPOST as any,
      {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth: j.auth,
        body: {
          entries: entries.map((e) => ({
            medicationId: j.id,
            skipped: false,
            ...e,
          })),
        },
      } as any,
    );
    return entries.map((_, i) => {
      const e = r.data?.entries?.[i];
      return {
        status: r.status,
        already: /already|duplicate/i.test(e?.status ?? ""),
        id: e?.intake?.id ?? e?.id ?? null,
        note: `${r.status} ${e?.status ?? JSON.stringify(r.error).slice(0, 60)}`,
      };
    });
  };
  const count = async () =>
    await prisma.medicationIntakeEvent.findMany({
      where: { medicationId: j.id, deletedAt: null, takenAt: { not: null } },
      orderBy: { takenAt: "asc" },
    });
  return { j, token, page, bulk, count, iso };
}
const ways = [
  "page",
  "page with a key",
  "page extra",
  "bulk",
  "bulk names no slot",
  "telegram",
  "token",
] as const;
it("one dose inside 60 seconds", async () => {
  writeFileSync(OUT, "");
  const say = (bad: string, text: string) =>
    appendFileSync(OUT, `${bad || "ok"} | ${text}\n`);
  for (const [kind, plans, over] of kinds)
    for (const first of ways)
      for (const second of ways)
        for (const gap of [0, 1000, 30_000, 59_999, 60_000, 90_000])
          for (const arrives of ["as taken", "hours later"]) {
            const live = ["telegram", "token"];
            if (
              arrives === "hours later" &&
              (live.includes(first) || live.includes(second))
            )
              continue;
            if (
              kind !== "as needed" &&
              ![0, 30_000, 59_999, 60_000].includes(gap)
            )
              continue;
            if (
              kind !== "as needed" &&
              arrives === "hours later" &&
              gap !== 30_000
            )
              continue;
            const w = await open(plans, over);
            const base = (await w.count()).length;
            const t0 = +w.j.t(`${D} 15:00`);
            const late = arrives === "as taken" ? 0 : 3 * 36e5;
            const send = async (way: string, at: number): Promise<Answer> => {
              const now = at + late;
              const key = `s33-key-${++n}`;
              if (way === "telegram") {
                vi.setSystemTime(now);
                const a = await markMedicationTaken(
                  w.j.userId,
                  w.j.id,
                  key,
                  "en",
                  w.j.tz,
                );
                return {
                  status: a.ok ? 200 : 422,
                  already: /already/i.test(a.message),
                  id: null,
                  note: a.message.replace(/\s+/g, " ").slice(0, 50),
                };
              }
              if (way === "token") {
                vi.setSystemTime(now);
                const r: any = await callRoute(
                  ingestPOST as any,
                  {
                    method: "POST",
                    route: "/api/ingest/medication",
                    auth: { kind: "bearer", token: w.token },
                    body: {
                      medicationName: "M",
                      takenAt: w.iso(at),
                      idempotencyKey: key,
                    },
                  } as any,
                );
                return {
                  status: r.status,
                  already:
                    /already|duplicate/i.test(JSON.stringify(r.data ?? "")) &&
                    !/"(alreadyTaken|duplicate)":false/.test(
                      JSON.stringify(r.data),
                    ),
                  id: null,
                  note: `${r.status} ${JSON.stringify(r.data ?? r.error).slice(0, 90)}`,
                };
              }
              if (way.startsWith("bulk"))
                return (
                  await w.bulk(
                    [
                      {
                        idempotencyKey: key,
                        takenAt: w.iso(at),
                        ...(way === "bulk"
                          ? { scheduledFor: w.iso(at) }
                          : {
                              scheduledFor: w.iso(at),
                              forceSlotInstant: null,
                            }),
                      },
                    ].map(({ forceSlotInstant: _f, ...e }: any) => e),
                    now,
                  )
                )[0]!;
              return w.page(
                at,
                now,
                way === "page extra" ? { extraDose: true } : {},
                way === "page with a key" ? key : undefined,
              );
            };
            const a = await send(first, t0);
            const b = await send(second, t0 + gap);
            const got = (await w.count()).length - base;
            const want = gap < 60_000 ? 1 : 2;
            say(
              [
                got !== want && `${got} OF ${want}`,
                want === 1 && got === 1 && !b.already && "DOES NOT SAY ALREADY",
                (a.status > 299 || b.status > 299) && "REFUSED",
              ]
                .filter(Boolean)
                .join("+"),
              `${kind} | ${first} then ${second} | ${gap} ms apart | sent ${arrives} | ${a.note} / ${b.note}`,
            );
          }
}, 3_000_000);
it("the other fixed steps", async () => {
  const P = `${process.cwd()}/journeys-out/F33.txt`;
  writeFileSync(P, "");
  const say = (ok: boolean, text: string) =>
    appendFileSync(P, `${ok ? "ok" : "WRONG"} | ${text}\n`);
  for (const [kind, plans, over] of kinds) {
    const t = (w: any, c: string) => +w.j.t(`${D} ${c}`);
    const show = (rows: any[], j: any) =>
      rows
        .map(
          (r) =>
            `${j.f(r.scheduledFor)}<-${new Date(r.takenAt).toISOString().slice(11, 19)}`,
        )
        .join(" ");
    for (const way of ["one bulk", "three bulks", "page"]) {
      const w = await open(plans, over);
      const base = (await w.count()).length;
      const at = ["15:00", "17:00", "19:00"].map((c) => t(w, c));
      const now = t(w, "20:00");
      const e = at.map((x) => ({
        idempotencyKey: `s33-key-${++n}`,
        takenAt: w.iso(x),
        scheduledFor: w.iso(x),
      }));
      const out = way === "one bulk" ? await w.bulk(e, now) : [];
      if (way === "three bulks")
        for (const x of e) out.push(...(await w.bulk([x], now)));
      if (way === "page") for (const x of at) out.push(await w.page(x, now));
      const rows = await w.count();
      say(
        rows.length - base === 3,
        `${kind} | three takes of 15:00, 17:00, 19:00 sent in one second, ${way} | ${rows.length - base} of 3 | ${out.map((o) => o.note).join(" / ")}`,
      );
    }
    for (const way of ["page", "bulk", "one bulk of two"])
      for (const d of [30_000, 60_000]) {
        const w = await open(plans, over);
        const base = (await w.count()).length;
        const s = t(w, "15:00");
        const now = t(w, "18:00");
        const e = [s + d, s].map((x) => ({
          idempotencyKey: `s33-key-${++n}`,
          takenAt: w.iso(x),
          scheduledFor: w.iso(x),
        }));
        if (way === "page") {
          await w.page(s + d, now);
          await w.page(s, now + 5000);
        } else if (way === "bulk") {
          await w.bulk([e[0]], now);
          await w.bulk([e[1]], now + 5000);
        } else await w.bulk(e, now);
        const got = (await w.count()).length - base;
        say(
          got === (d < 60_000 ? 1 : 2),
          `${kind} | the later one arrives first, ${d / 1000} s apart, ${way} | ${got}`,
        );
      }
    for (const way of ["page", "page extra", "bulk"]) {
      const w = await open(plans, over);
      const base = (await w.count()).length;
      const s = t(w, "15:00");
      const go = async (at: number) =>
        way === "bulk"
          ? (
              await w.bulk(
                [
                  {
                    idempotencyKey: `s33-key-${++n}`,
                    takenAt: w.iso(at),
                    scheduledFor: w.iso(at),
                  },
                ],
                at,
              )
            )[0]!
          : w.page(at, at, way === "page extra" ? { extraDose: true } : {});
      await go(s);
      const row = (await w.count()).at(-1)!;
      vi.setSystemTime(s + 10_000);
      const { DELETE } =
        await import("@/app/api/medications/[id]/intake/[eventId]/route");
      const del: any = await callRoute(
        DELETE as any,
        {
          method: "DELETE",
          route: "/api/medications/{id}/intake/{eventId}",
          params: { id: w.j.id, eventId: row.id },
          auth: w.j.auth,
        } as any,
      );
      const gone = (await w.count()).length - base;
      const again = await go(s + 20_000);
      const rows = await w.count();
      say(
        gone === 0 && rows.length - base === 1 && !again.already,
        `${kind} | deleted and tapped again after 20 s, ${way} | delete ${del.status}, left ${gone}, then ${rows.length - base} ${again.note}`,
      );
      const same = await go(s + 40_000);
      say(
        (await w.count()).length - base === 1 && same.already,
        `${kind} | and a double tap on that one, ${way} | ${(await w.count()).length - base} ${same.note}`,
      );
    }
    for (const [what, moved, later] of [
      ["the same", 0, 600_000],
      ["another takenAt", 300_000, 600_000],
      ["the same, a day later", 0, 864e5],
    ] as [string, number, number][]) {
      const w = await open(plans, over);
      const base = (await w.count()).length;
      const s = t(w, "15:00");
      const key = `s33-key-${++n}`;
      const [a] = await w.bulk(
        [{ idempotencyKey: key, takenAt: w.iso(s), scheduledFor: w.iso(s) }],
        s + 1000,
      );
      const [b] = await w.bulk(
        [
          {
            idempotencyKey: key,
            takenAt: w.iso(s + moved),
            scheduledFor: w.iso(s + moved),
          },
        ],
        s + 1000 + later,
      );
      const got = (await w.count()).length - base;
      say(
        got === 1,
        `${kind} | same key again, ${what} | ${got} | ${a!.note} / ${b!.note}`,
      );
    }
    {
      const w = await open(plans, over);
      const base = (await w.count()).length;
      const s = t(w, "15:00");
      await getPrismaClient().medication.update({
        where: { id: w.j.id },
        data: {
          externalSource: "APPLE_HEALTH",
          externalId: `med33-${++n}`,
        } as any,
      });
      const ext = (id: string, at: number) => ({
        idempotencyKey: `s33-key-${++n}`,
        externalId: id,
        source: "APPLE_HEALTH",
        takenAt: w.iso(at),
        scheduledFor: w.iso(at),
      });
      const out = await w.bulk(
        [ext(`h33-${n}a`, s), ext(`h33-${n}b`, s + 30_000)],
        s + 60_000,
      );
      const got = (await w.count()).length - base;
      say(
        got === 2,
        `${kind} | two Apple Health events 30 s apart | ${got} of 2 | ${out.map((o) => o.note).join(" / ")} | ${show((await w.count()).slice(base), w.j)}`,
      );
    }
  }
  for (const [name, plans] of [
    ["daily 15", [{ key: "A", time: "15:00" }]],
    [
      "daily 15 beside every 7 09",
      [
        { key: "A", time: "15:00" },
        { key: "B", time: "09:00", every: 7 },
      ],
    ],
    ["every 7 15", [{ key: "A", time: "15:00", every: 7 }]],
  ] as [string, Plan[]][])
    for (const gap of [10_000, 30_000, 59_999, 60_000, 300_000]) {
      const w = await open(plans, {}, false);
      if (plans.length > 1)
        await w.j.take(`${D} 09:00`, { named: `${D} 09:00` });
      const base = (await w.count()).length;
      const s = +w.j.t(`${D} 15:00`);
      await w.page(s + 60_000, s + 60_000, { scheduledFor: w.iso(s) });
      const b = await w.page(s + 60_000 + gap, s + 60_000 + gap, {
        extraDose: true,
      });
      const rows = (await w.count()).slice(base);
      say(
        rows.length === 2,
        `${name} | the planned dose, then an extra one after ${gap} ms | ${rows.length} of 2 | ${b.note} | ${rows.map((r) => `${w.j.f(r.scheduledFor)}<-${w.j.f(r.takenAt)}`).join(" ")}`,
      );
    }
  for (const [name, plans] of [
    ["daily 14", [{ key: "A", time: "14:00" }]],
    [
      "daily 14 beside every 7 09",
      [
        { key: "A", time: "14:00" },
        { key: "B", time: "09:00", every: 7 },
      ],
    ],
    ["WE 14", [{ key: "A", time: "14:00", days: "WE" }]],
  ] as [string, Plan[]][])
    for (const early of [
      6 * 36e5 - 1000,
      6 * 36e5,
      6 * 36e5 + 1,
      6 * 36e5 + 1000,
    ])
      for (const way of ["page", "bulk"]) {
        const w = await open(
          plans.map((p) => ({ ...p })),
          {},
          false,
        );
        const s = +w.j.t(`${D} 14:00`);
        const at = s - early;
        const a =
          way === "page"
            ? await w.page(at, at, { scheduledFor: w.iso(s) })
            : (
                await w.bulk(
                  [
                    {
                      idempotencyKey: `s33-key-${++n}`,
                      takenAt: w.iso(at),
                      scheduledFor: w.iso(s),
                    },
                  ],
                  at,
                )
              )[0]!;
        const row = (await w.count()).find((r) => +r.takenAt! === at);
        const onSlot = !!row && +row.scheduledFor === s;
        say(
          !!row && onSlot === early <= 6 * 36e5,
          `${name} | names 14:00 ${early / 1000} s early, ${way} | ${row ? (onSlot ? "planned dose" : "extra") : "nothing stored"} | ${a.note}`,
        );
      }
}, 3_000_000);
