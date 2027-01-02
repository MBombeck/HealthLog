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
import { encrypt } from "@/lib/crypto";
import { streamFullBackupJson } from "@/lib/export/full-backup-stream";
import { makeSession } from "../../kit/factories";
import { seedAdminSession } from "../backup-fixture";
import { cookieJar } from "../mock-next-headers";
import { POST as restore } from "../restore-job-driver";
import { getPrismaClient, truncateAllTables } from "../setup";
import { Journey, wire, type Plan } from "./kit";
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});
const prisma = getPrismaClient();
const D = "2026-07-08";
async function throughBackup(j: Journey, purpose: any) {
  let file = "";
  await streamFullBackupJson(
    prisma,
    j.userId,
    (chunk) => void (file += chunk),
    { purpose },
  );
  const moved = (file.match(/movedSlots/g) ?? []).length;
  const was = await prisma.user.findUniqueOrThrow({ where: { id: j.userId } });
  await prisma.user.delete({ where: { id: j.userId } });
  const user = await prisma.user.create({
    data: {
      id: was.id,
      username: was.username,
      email: was.email,
      timezone: was.timezone,
    },
  });
  const backup = await prisma.dataBackup.create({
    data: { userId: user.id, type: "ZZ", data: encrypt(file) },
  });
  cookieJar.clear();
  await seedAdminSession(prisma);
  const r = await restore(
    new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESTORE" }),
    }) as never,
    { params: Promise.resolve({ id: backup.id }) },
  );
  if (r.status !== 200)
    throw new Error(
      `restore ${r.status} ${JSON.stringify(await r.json()).slice(0, 300)}`,
    );
  cookieJar.clear();
  j.auth = await makeSession(
    await prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
  );
  await prisma.session.updateMany({
    data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
  });
  j.id = (
    await prisma.medication.findFirstOrThrow({ where: { userId: user.id } })
  ).id;
  return moved;
}
/** A change of plan that moved doses, then the account saved and read back: every surface answers as it did, now and on the days after. */
it("moved doses through a backup", async () => {
  const OUT = `${process.cwd()}/journeys-out/B28.txt`;
  writeFileSync(OUT, "");
  const A = (time: string | string[], more: object = {}) =>
    ({ key: "A", time, ...more }) as Plan;
  const B = { key: "B", time: "13:00", every: 7 } as Plan;
  const cases: [string, Plan[], Plan[], string, string][] = [
    ["08 to 14", [A("08:00")], [A("14:00")], "08:00", "10:00"],
    ["08 to 07", [A("08:00")], [A("07:00")], "08:00", "10:00"],
    [
      "08+20 to 09+21",
      [A(["08:00", "20:00"])],
      [A(["09:00", "21:00"])],
      "08:00",
      "10:00",
    ],
    [
      "WE to TH",
      [A("08:00", { days: "WE" })],
      [A("08:00", { days: "TH" })],
      "08:00",
      "10:00",
    ],
    [
      "WE to every 2 weeks",
      [A("08:00", { days: "WE" })],
      [A("08:00", { days: "WE;INTERVAL=2" })],
      "08:00",
      "10:00",
    ],
    [
      "08 to 14 beside every 7",
      [A("08:00"), B],
      [A("14:00"), B],
      "08:00",
      "10:00",
    ],
    [
      "every 3 08 to 10",
      [A("08:00", { every: 3 })],
      [A("10:00", { every: 3 })],
      "08:00",
      "10:30",
    ],
    [
      "every 7 to 14 beside daily",
      [A("08:00", { every: 7 }), { key: "B", time: "20:00" } as Plan],
      [A("14:00", { every: 7 }), { key: "B", time: "20:00" } as Plan],
      "08:00",
      "10:00",
    ],
    [
      "daily 08 to every 3",
      [A("08:00")],
      [A("08:00", { every: 3 })],
      "08:00",
      "10:00",
    ],
  ];
  for (const [name, before, after, clock, changeAt] of cases)
    for (const answer of ["taken", "taken late", "skipped", "open"])
      for (const twice of [false, true]) {
        const plays: any[] = [];
        let moved = 0;
        let failed = "";
        for (const how of [
          "as it was",
          "disaster-recovery",
          "portable-export",
        ]) {
          await truncateAllTables(prisma);
          const j = new Journey("P28");
          await j.start("2026-07-01 00:00", before);
          await prisma.session.updateMany({
            data: { expiresAt: new Date("2027-12-01T00:00:00Z") },
          });
          for (const p of before)
            for (const t of [p.time].flat() as string[])
              for (let d = 1; d < 8; d += p.every ?? (p.days ? 7 : 1))
                await j.take(`2026-07-0${d} ${t}`, {
                  named: `2026-07-0${d} ${t}`,
                });
          const due = before[0]!.every === 3 ? "2026-07-10" : D;
          await j.see(`${due} ${clock}`);
          if (answer.startsWith("taken"))
            await j.take(`${due} ${answer === "taken" ? clock : "09:50"}`, {
              named: `${due} ${clock}`,
            });
          if (answer === "skipped")
            await j.take(`${due} 08:10`, {
              named: `${due} ${clock}`,
              skip: true,
            });
          await j.med(
            `${due} ${changeAt}`,
            { schedules: after.map(wire) },
            "change",
          );
          if (twice) {
            const again = after.map((p, i) =>
              i
                ? p
                : {
                    ...p,
                    time: [p.time].flat().map((t) => `${t.slice(0, 2)}:30`),
                  },
            );
            await j.med(
              `${due} ${changeAt.slice(0, 3)}45`,
              { schedules: again.map(wire) },
              "again",
            );
          }
          await j.see(`${due} 11:00`);
          j.at(`${due} 11:01`);
          try {
            if (how !== "as it was") moved = await throughBackup(j, how);
            const seen: any[] = [];
            const day = (k: number) =>
              new Date(Date.parse(`${due}T12:00:00Z`) + k * 864e5)
                .toISOString()
                .slice(0, 10);
            for (const at of [
              `${due} 11:02`,
              `${due} 14:35`,
              `${due} 21:35`,
              `${day(1)} 07:35`,
              `${day(1)} 14:35`,
              `${day(3)} 10:35`,
              `${day(7)} 08:35`,
              `${day(8)} 08:35`,
            ])
              seen.push([at.slice(5), await j.see(at)]);
            plays.push([how, seen]);
          } catch (e) {
            failed += ` ${how}: ${String((e as Error).message).slice(0, 300)}`;
          }
        }
        const control = plays[0]?.[1];
        const bad: string[] = failed ? [`FAILED${failed}`] : [];
        for (const [how, seen] of plays.slice(1))
          for (const [k, [at, s]] of seen.entries())
            for (const key of [
              "list",
              "card",
              "today",
              "missed",
              "extra",
              "adh",
              "sent",
            ])
              if (s[key] !== control[k][1][key])
                bad.push(
                  `${how} ${at} ${key}: ${control[k][1][key]} became ${s[key]}`,
                );
        appendFileSync(
          OUT,
          `${bad.length ? (bad.every((x) => / sent: /.test(x)) ? "SENT DIFFERS" : "DIFFERS") : "ok"} | ${name}${twice ? ", twice" : ""} | ${answer} | moved ${moved} | ${bad.slice(0, 6).join(" ;; ")} | control ${control
            ?.slice(0, 3)
            .map(([at, s]: any) => `${at} list ${s.list} today ${s.today}`)
            .join(" / ")}\n`,
        );
      }
}, 3_500_000);
