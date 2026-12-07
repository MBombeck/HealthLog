/**
 * The saved homes and the home each UTC day counted for (#1759), both ends
 * of the backup. They ride the environment section
 * (`environment-backup.ts`), which calls in here, for the reason the
 * location periods do: the resolver reads the day assignments live, so
 * readings restored without them would resolve to no home at all, and a
 * later activation would claim them.
 *
 * Locations follow the two purposes like every other one
 * (`environment-location-fields.ts`). A home carries its source `id` only so
 * the days can name it; the restore mints new ids and maps them. A file
 * written before several homes existed carries neither key: the restore then
 * rebuilds the one home the account settings carried
 * (`homeLocationEncrypted`, `homeTimezone`, `homeSince`), as the migration
 * that introduced the homes did.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import {
  locationFields,
  restoredLocation,
} from "@/lib/export/environment-location-fields";

/** One saved home. */
export interface EnvironmentHomeBackupEntry {
  /** The source id, only so the day entries can name the home. */
  id: string;
  lat: number | null;
  lon: number | null;
  label: string | null;
  /** The sealed location, base64; disaster-recovery files only. */
  locationEncrypted?: string | null;
  timezone: string;
  /** True for the active home. */
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** The home that counted for one UTC day. */
export interface EnvironmentHomeDayBackupEntry {
  /** UTC `YYYY-MM-DD`. A string end to end. */
  date: string;
  /** The source id of the saved home; null once that home was removed. */
  homeId: string | null;
  lat: number | null;
  lon: number | null;
  label: string | null;
  locationEncrypted?: string | null;
  timezone: string;
  activatedAt: string;
  createdAt: string;
  updatedAt: string;
}

const ENVIRONMENT_HOME_BACKUP_SELECT = {
  id: true,
  locationEncrypted: true,
  timezone: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.EnvironmentHomeSelect;

const ENVIRONMENT_HOME_DAY_BACKUP_SELECT = {
  date: true,
  homeId: true,
  locationEncrypted: true,
  timezone: true,
  activatedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.EnvironmentHomeDaySelect;

/** Both lists of the section, read for one account. */
export async function buildHomesBackup(
  prisma: Pick<PrismaClient, "environmentHome" | "environmentHomeDay" | "user">,
  userId: string,
  disasterRecovery: boolean,
): Promise<{
  environmentHomes: EnvironmentHomeBackupEntry[];
  environmentHomeDays: EnvironmentHomeDayBackupEntry[];
}> {
  const [homeRows, homeDayRows, owner] = await Promise.all([
    prisma.environmentHome.findMany({
      where: { userId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: ENVIRONMENT_HOME_BACKUP_SELECT,
    }),
    prisma.environmentHomeDay.findMany({
      where: { userId },
      orderBy: [{ date: "asc" }, { id: "asc" }],
      select: ENVIRONMENT_HOME_DAY_BACKUP_SELECT,
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { environmentActiveHomeId: true },
    }),
  ]);
  return {
    environmentHomes: homeRows.map((row) => ({
      id: row.id,
      ...locationFields(row.locationEncrypted, disasterRecovery),
      timezone: row.timezone,
      active: row.id === owner?.environmentActiveHomeId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
    environmentHomeDays: homeDayRows.map((row) => ({
      date: row.date,
      homeId: row.homeId,
      ...locationFields(row.locationEncrypted, disasterRecovery),
      timezone: row.timezone,
      activatedAt: row.activatedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

type OptionalNullable<T> = { [K in keyof T]?: T[K] | undefined };

export type RestoredEnvironmentHome = Pick<
  EnvironmentHomeBackupEntry,
  "id" | "lat" | "lon" | "label" | "timezone" | "active"
> &
  OptionalNullable<
    Pick<
      EnvironmentHomeBackupEntry,
      "locationEncrypted" | "createdAt" | "updatedAt"
    >
  >;

export type RestoredEnvironmentHomeDay = Pick<
  EnvironmentHomeDayBackupEntry,
  "date" | "homeId" | "lat" | "lon" | "label" | "timezone" | "activatedAt"
> &
  OptionalNullable<
    Pick<
      EnvironmentHomeDayBackupEntry,
      "locationEncrypted" | "createdAt" | "updatedAt"
    >
  >;

/**
 * Empty the account's homes before the restore writes them, days first: they
 * point at a home, which is the order the wipe keeps too.
 */
export async function clearHomes(
  tx: Prisma.TransactionClient,
  ownerId: string,
): Promise<{ environmentHomes: number; environmentHomeDays: number }> {
  const days = await tx.environmentHomeDay.deleteMany({
    where: { userId: ownerId },
  });
  const homes = await tx.environmentHome.deleteMany({
    where: { userId: ownerId },
  });
  return { environmentHomes: homes.count, environmentHomeDays: days.count };
}

/**
 * The saved homes and their days. Runs after the account settings,
 * which wrote the active home's `home*` columns.
 *
 * A file that carries homes restores them with new ids, the days mapped onto
 * them (a day naming a home the file does not carry keeps its own copy of
 * the place and no home), and the active one named on the account, whose
 * location and zone the `home*` columns then follow. A file without homes
 * (written before several homes existed) while the account settings carried a home gets that
 * home rebuilt as its one saved home, active, counting from `homeSince`, the
 * rule the resolver applied before several homes existed.
 */
export async function restoreHomes(
  tx: Prisma.TransactionClient,
  ownerId: string,
  payload: {
    environmentHomes?: RestoredEnvironmentHome[];
    environmentHomeDays?: RestoredEnvironmentHomeDay[];
  },
  unopened: string[],
): Promise<void> {
  const homes = payload.environmentHomes ?? [];
  const days = payload.environmentHomeDays ?? [];

  if (homes.length === 0 && days.length === 0) {
    const owner = await tx.user.findUnique({
      where: { id: ownerId },
      select: {
        homeLocationEncrypted: true,
        homeTimezone: true,
        homeSince: true,
        timezone: true,
      },
    });
    const sealed = owner?.homeLocationEncrypted;
    if (!owner || !sealed || sealed.byteLength === 0) {
      await tx.user.update({
        where: { id: ownerId },
        data: { environmentActiveHomeId: null },
      });
      return;
    }
    const timezone = owner.homeTimezone ?? owner.timezone;
    const home = await tx.environmentHome.create({
      data: { userId: ownerId, locationEncrypted: sealed, timezone },
      select: { id: true },
    });
    if (owner.homeSince) {
      await tx.environmentHomeDay.create({
        data: {
          userId: ownerId,
          // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: the home timeline is keyed on UTC days, as `homeSince` always was
          date: owner.homeSince.toISOString().slice(0, 10),
          homeId: home.id,
          locationEncrypted: sealed,
          timezone,
          activatedAt: owner.homeSince,
        },
      });
    }
    await tx.user.update({
      where: { id: ownerId },
      data: { environmentActiveHomeId: home.id },
    });
    return;
  }

  const idBySource = new Map<string, string>();
  let activeId: string | null = null;
  let activeHome: { sealed: Uint8Array<ArrayBuffer>; timezone: string } | null =
    null;
  for (const entry of homes) {
    const sealed = restoredLocation(
      entry,
      `environmentHomes.${entry.id}`,
      unopened,
    );
    // A home without a place is no home; nothing is invented.
    if (!sealed || idBySource.has(entry.id)) continue;
    const { id } = await tx.environmentHome.create({
      data: {
        userId: ownerId,
        locationEncrypted: sealed,
        timezone: entry.timezone,
        ...(entry.createdAt ? { createdAt: new Date(entry.createdAt) } : {}),
        ...(entry.updatedAt ? { updatedAt: new Date(entry.updatedAt) } : {}),
      },
      select: { id: true },
    });
    idBySource.set(entry.id, id);
    if (entry.active && activeId === null) {
      activeId = id;
      activeHome = { sealed, timezone: entry.timezone };
    }
  }

  const seenDays = new Set<string>();
  const dayRows = days.flatMap((entry) => {
    if (seenDays.has(entry.date)) return [];
    const sealed = restoredLocation(
      entry,
      `environmentHomeDays.${entry.date}`,
      unopened,
    );
    if (!sealed) return [];
    seenDays.add(entry.date);
    return [
      {
        userId: ownerId,
        date: entry.date,
        homeId: entry.homeId ? (idBySource.get(entry.homeId) ?? null) : null,
        locationEncrypted: sealed,
        timezone: entry.timezone,
        activatedAt: new Date(entry.activatedAt),
        ...(entry.createdAt ? { createdAt: new Date(entry.createdAt) } : {}),
        ...(entry.updatedAt ? { updatedAt: new Date(entry.updatedAt) } : {}),
      },
    ];
  });
  if (dayRows.length > 0) {
    await tx.environmentHomeDay.createMany({ data: dayRows });
  }

  await tx.user.update({
    where: { id: ownerId },
    data: {
      environmentActiveHomeId: activeId,
      // The current-home columns follow the active home, whatever the
      // account settings said about them.
      ...(activeHome
        ? {
            homeLocationEncrypted: activeHome.sealed,
            homeTimezone: activeHome.timezone,
          }
        : {}),
    },
  });
}
