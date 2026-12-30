/**
 * What v1.51 added answers the same before and after a restore.
 *
 * `backup-round-trip.test.ts` compares columns. This one asks what a person
 * sees: the read routes of the blood pressure week, the visit questions, the
 * minimum stock, the sync exclusions, the homes and the document folder, on
 * the seeded account, after the account was deleted, created again and
 * restored through the admin route. Row ids and write times differ by design
 * in a portable file and are left out of the comparison.
 *
 * The second half restores a file an older release wrote: the values two
 * migrations of v1.51 corrected must not come back uncorrected.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { GET as readFolders } from "@/app/api/documents/folders/route";
import { GET as readVisit } from "@/app/api/encounters/[id]/route";
import { GET as readEnvironment } from "@/app/api/environment/route";
import { GET as readExclusions } from "@/app/api/integrations/sync-exclusions/route";
import { GET as readWeek } from "@/app/api/measurements/blood-pressure/home-week/route";
import { GET as readMedications } from "@/app/api/medications/route";
import { encrypt } from "@/lib/crypto";
import { sealLocation } from "@/lib/environment/location-cipher";
import { streamFullBackupJson } from "@/lib/export/full-backup-stream";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";

import { callRoute } from "../kit/call-route";
import { makeSession } from "../kit/factories";
import {
  AT,
  OWNER_ID,
  createOwner,
  seedAdminSession,
  seedEveryTwoEndedModel,
} from "./backup-fixture";
import { cookieJar } from "./mock-next-headers";
import { POST as restore } from "./restore-job-driver";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
/** The parts of a file the older-release cases rewrite. */
interface OldFile {
  accountSettings: Record<string, unknown>;
  intakeEvents: Array<Record<string, unknown>>;
}

const PURPOSES = ["disaster-recovery", "portable-export"] as const;

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
});
afterAll(() => truncateAllTables(prisma));

/**
 * The answer without what a new row gets anew: ids, links to them, write
 * times, and the low-stock notice a portable restore marks as told.
 */
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          !/^(id|.*Id|href|createdAt|updatedAt|lowStockNotifiedAt)$/.test(key),
      )
      .map(([key, inner]) => [key, comparable(inner)]),
  );
}

async function surfaces() {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: OWNER_ID } });
  const auth = await makeSession(user);
  const visit = await prisma.encounterQuestion.findFirstOrThrow({
    where: { userId: OWNER_ID },
    orderBy: { position: "asc" },
  });
  const answers = {
    week: await callRoute(readWeek, {
      method: "GET",
      route: "/api/measurements/blood-pressure/home-week",
      auth,
    }),
    visit: await callRoute(readVisit, {
      method: "GET",
      route: "/api/encounters/{id}",
      params: { id: visit.encounterId },
      auth,
    }),
    medications: await callRoute(readMedications, {
      method: "GET",
      route: "/api/medications",
      auth,
    }),
    exclusions: await callRoute(readExclusions, {
      method: "GET",
      route: "/api/integrations/sync-exclusions",
      query: { source: "GARMIN" },
      auth,
    }),
    environment: await callRoute(readEnvironment, {
      method: "GET",
      route: "/api/environment",
      auth,
    }),
  };
  const out: Record<string, unknown> = {};
  for (const [name, answer] of Object.entries(answers)) {
    expect(answer.status, `${name}: ${JSON.stringify(answer.body)}`).toBe(200);
    out[name] = comparable(answer.data);
  }
  return out;
}

async function restoreInto(file: string) {
  await prisma.user.delete({ where: { id: OWNER_ID } });
  await createOwner(prisma);
  await restoreFile(file);
}

async function restoreFile(file: string) {
  const backup = await prisma.dataBackup.create({
    data: { userId: OWNER_ID, type: "NEW_IN_1510", data: encrypt(file) },
  });
  cookieJar.clear();
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  if (admin) await prisma.user.delete({ where: { id: admin.id } });
  await seedAdminSession(prisma);
  const response = await restore(
    new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESTORE" }),
    }) as never,
    { params: Promise.resolve({ id: backup.id }) },
  );
  expect(response.status, JSON.stringify(await response.json())).toBe(200);
}

async function exportFile(purpose: (typeof PURPOSES)[number]) {
  let file = "";
  await streamFullBackupJson(
    prisma,
    OWNER_ID,
    (chunk) => void (file += chunk),
    {
      purpose,
    },
  );
  return file;
}

describe("what v1.51 added answers the same after a restore", () => {
  it.each(PURPOSES)("through a %s file", async (purpose) => {
    await createOwner(prisma);
    await seedEveryTwoEndedModel(prisma);
    // A week that is running now, so the week view has something to show.
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    await prisma.bpHomeWeek.create({
      data: {
        userId: OWNER_ID,
        startDay: new Date(today.getTime() - 2 * 86_400_000),
        plannedDays: 7,
        timeZone: "Europe/Berlin",
        morningHour: 7,
        eveningHour: 20,
        reminders: true,
      },
    });

    // Activating a home fills the account's own columns too; the seed only
    // names the home.
    await prisma.user.update({
      where: { id: OWNER_ID },
      data: {
        homeLocationEncrypted: sealLocation({
          lat: 52.5,
          lon: 13.4,
          label: "Berlin",
        }),
        homeTimezone: "Europe/Berlin",
        homeSince: AT("2026-06-21T18:30:00.000Z"),
      },
    });
    // A portable file with documents in it is refused by design.
    if (purpose === "portable-export") {
      await prisma.inboundDocument.deleteMany({ where: { userId: OWNER_ID } });
    }

    const before = await surfaces();
    expect(before.week).toMatchObject({ week: { reminders: true } });
    await restoreInto(await exportFile(purpose));
    expect(await surfaces()).toEqual(before);

    // A switched-off metric stays off for the next sync.
    const { kept } = await withoutExcludedReadings(
      prisma,
      [
        { type: "VO2_MAX", measuredAt: AT("2026-08-01T10:00:00.000Z") },
        { type: "SLEEP_DURATION", measuredAt: AT("2026-06-11T06:00:00.000Z") },
        { type: "SLEEP_DURATION", measuredAt: AT("2026-06-20T06:00:00.000Z") },
      ] as const,
      (row) => ({ userId: OWNER_ID, source: "GARMIN", ...row }),
    );
    expect(kept).toHaveLength(1);

    // The folder is back and says that its key is missing.
    const owner = await prisma.user.findUniqueOrThrow({
      where: { id: OWNER_ID },
    });
    const folders = await callRoute(readFolders, {
      method: "GET",
      route: "/api/documents/folders",
      auth: await makeSession(owner),
    });
    expect(folders.status, JSON.stringify(folders.body)).toBe(200);
    expect(folders.data).toMatchObject({
      sources: [{ folderRef: "1AbCdEfGhIjKlMnOpQrStUv", hasKey: false }],
    });
  });
});

describe("a file written before v1.51", () => {
  const kinds = ["medication", "feature_offer"];

  async function restoreOld(mutate: (file: OldFile) => void) {
    await createOwner(prisma);
    await seedEveryTwoEndedModel(prisma);
    const file = JSON.parse(await exportFile("disaster-recovery"));
    mutate(file);
    await restoreInto(JSON.stringify(file));
  }

  const storedKinds = async () =>
    (
      (await prisma.user.findUniqueOrThrow({ where: { id: OWNER_ID } }))
        .dashboardWidgetsJson as { enabledHeroItemKinds?: string[] } | null
    )?.enabledHeroItemKinds;

  it("does not switch the night rating off", async () => {
    await restoreOld((file) => {
      delete file.accountSettings.weekStart;
      file.accountSettings.dashboardWidgetsJson = {
        version: 1,
        widgets: [],
        enabledHeroItemKinds: kinds,
      };
    });
    expect(await storedKinds()).toEqual([...kinds, "sleep_rating"]);
  });

  it("while a file from v1.51 keeps the person's switch", async () => {
    await restoreOld((file) => {
      expect(file.accountSettings).toHaveProperty("weekStart");
      file.accountSettings.dashboardWidgetsJson = {
        version: 1,
        widgets: [],
        enabledHeroItemKinds: kinds,
      };
    });
    expect(await storedKinds()).toEqual(kinds);
  });

  it("clears a doubtful Apple Health stamp on a dose, and keeps a certain one", async () => {
    const stamped = (over: object) => ({
      takenAt: "2026-07-01T08:04:00.000Z",
      takenVia: "APPLE_HEALTH",
      skipped: false,
      deletedAt: null,
      ...over,
    });
    await restoreOld((file) => {
      delete file.accountSettings.weekStart;
      const [template] = file.intakeEvents;
      file.intakeEvents.push(
        {
          ...template,
          ...stamped({ source: "WEB", syncVersion: 1 }),
          id: "dose-ticked-first",
          scheduledFor: "2026-05-01T08:00:00.000Z",
          externalId: "health-dose-1",
        },
        {
          ...template,
          ...stamped({ source: "APPLE_HEALTH", syncVersion: 0 }),
          id: "dose-from-health",
          scheduledFor: "2026-05-02T08:00:00.000Z",
          externalId: "health-dose-2",
        },
      );
    });
    const rows = await prisma.medicationIntakeEvent.findMany({
      where: { id: { in: ["dose-ticked-first", "dose-from-health"] } },
      orderBy: { scheduledFor: "asc" },
      select: { id: true, takenVia: true },
    });
    expect(rows).toEqual([
      { id: "dose-ticked-first", takenVia: null },
      { id: "dose-from-health", takenVia: "APPLE_HEALTH" },
    ]);
  });
});
