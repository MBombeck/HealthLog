/**
 * Saved homes and the active one (v1.51, #1759).
 *
 * An account keeps several homes and one of them is active. Activating a home
 * does three things in one transaction:
 *
 *   - it records the home for the current UTC day (`EnvironmentHomeDay`), so
 *     the last activation of a day counts for the whole day and an earlier
 *     day keeps the home it had;
 *   - it copies the home's location and zone onto the account's `home*`
 *     columns and stamps `homeSince` with the activation instant, so every
 *     reader of "the current home" keeps reading one row;
 *   - it points `environmentActiveHomeId` at the home.
 *
 * This file is the only writer of those columns outside the backup restore,
 * which brings them back as they were saved. Activating the home that is
 * already active changes nothing and records nothing, so an automation that
 * fires twice on arrival leaves one entry.
 */
import type { Prisma } from "@/generated/prisma/client";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import {
  readLocation,
  sealLocation,
  type CoarseLocation,
} from "@/lib/environment/location-cipher";
import { roundCoarse } from "@/lib/environment/open-meteo";
import { utcDayKey } from "@/lib/environment/service";

/** Saved homes an account may hold; a city list, not a diary. */
export const MAX_SAVED_HOMES = 20;

/** A saved home as the API answers it. */
export interface SavedHome {
  id: string;
  lat: number;
  lon: number;
  /** Null for a home saved without a name (allowed since v1.25). */
  label: string | null;
  timezone: string;
  createdAt: string;
}

export interface HomesOverview {
  homes: SavedHome[];
  activeHomeId: string | null;
  /** The first UTC day a home counted for; null when none ever did. */
  firstHomeDay: string | null;
}

const HOME_SELECT = {
  id: true,
  locationEncrypted: true,
  timezone: true,
  createdAt: true,
} as const satisfies Prisma.EnvironmentHomeSelect;

function toSavedHome(row: {
  id: string;
  locationEncrypted: Uint8Array;
  timezone: string;
  createdAt: Date;
}): SavedHome | null {
  const location = readLocation(row.locationEncrypted);
  if (!location) return null;
  return {
    id: row.id,
    lat: location.lat,
    lon: location.lon,
    label: location.label === "" ? null : location.label,
    timezone: row.timezone,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The saved homes, oldest first, with the active one named. */
export async function readHomes(userId: string): Promise<HomesOverview> {
  const [rows, user, first] = await Promise.all([
    prisma.environmentHome.findMany({
      where: { userId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: HOME_SELECT,
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { environmentActiveHomeId: true },
    }),
    prisma.environmentHomeDay.findFirst({
      where: { userId },
      orderBy: { date: "asc" },
      select: { date: true },
    }),
  ]);
  return {
    homes: rows.flatMap((row) => toSavedHome(row) ?? []),
    activeHomeId: user?.environmentActiveHomeId ?? null,
    firstHomeDay: first?.date ?? null,
  };
}

/** Same place, same name, same zone: saving it again reuses the saved home. */
function samePlace(a: CoarseLocation, b: CoarseLocation): boolean {
  return (
    roundCoarse(a.lat) === roundCoarse(b.lat) &&
    roundCoarse(a.lon) === roundCoarse(b.lon) &&
    a.label === b.label
  );
}

export type SaveHomeResult =
  | { outcome: "limit" }
  | {
      outcome: "saved";
      home: SavedHome;
      created: boolean;
      /** The activation this save ran, or null when it ran none. */
      activation: ActivateHomeResult | null;
    };

/**
 * Save a home. The same place saved again returns the home already saved.
 * The first home of an account becomes active at once; any later one waits
 * until it is activated, unless `activate` asks for it now.
 */
export async function saveHome(
  userId: string,
  input: CoarseLocation & { timezone: string },
  options: { activate?: boolean; now?: Date; ipAddress?: string | null } = {},
): Promise<SaveHomeResult> {
  const now = options.now ?? new Date();
  const location: CoarseLocation = {
    lat: roundCoarse(input.lat),
    lon: roundCoarse(input.lon),
    label: input.label,
  };
  const rows = await prisma.environmentHome.findMany({
    where: { userId },
    select: HOME_SELECT,
  });
  const existing = rows.find((row) => {
    const opened = readLocation(row.locationEncrypted);
    return (
      opened !== null &&
      row.timezone === input.timezone &&
      samePlace(opened, location)
    );
  });

  let row = existing ?? null;
  if (!row) {
    if (rows.length >= MAX_SAVED_HOMES) return { outcome: "limit" };
    row = await prisma.environmentHome.create({
      data: {
        userId,
        locationEncrypted: sealLocation(location),
        timezone: input.timezone,
      },
      select: HOME_SELECT,
    });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { environmentActiveHomeId: true },
  });
  const shouldActivate =
    options.activate === true || !user?.environmentActiveHomeId;
  const activation = shouldActivate
    ? await activateHome(userId, row.id, { now, ipAddress: options.ipAddress })
    : null;
  return {
    outcome: "saved",
    home: toSavedHome(row)!,
    created: existing === undefined,
    activation,
  };
}

export type ActivateHomeResult =
  | { outcome: "not_found" }
  | {
      outcome: "activated" | "unchanged";
      activeHomeId: string;
      activatedAt: Date;
    };

/**
 * Make a saved home the active one. Unknown ids and ids of another account are
 * `not_found`, alike. The home already active is `unchanged`, with the instant
 * it was activated, and nothing is written. A switch is audited in the same
 * transaction (`environment.home.activate`), whichever path asked for it.
 */
export async function activateHome(
  userId: string,
  homeId: string,
  options: { now?: Date; ipAddress?: string | null } = {},
): Promise<ActivateHomeResult> {
  const now = options.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const [home, user] = await Promise.all([
      tx.environmentHome.findFirst({
        where: { id: homeId, userId },
        select: { id: true, locationEncrypted: true, timezone: true },
      }),
      tx.user.findUnique({
        where: { id: userId },
        select: { environmentActiveHomeId: true, homeSince: true },
      }),
    ]);
    if (!home || !user) return { outcome: "not_found" as const };
    if (user.environmentActiveHomeId === home.id && user.homeSince) {
      return {
        outcome: "unchanged" as const,
        activeHomeId: home.id,
        activatedAt: user.homeSince,
      };
    }

    const date = utcDayKey(now);
    const day = {
      homeId: home.id,
      locationEncrypted: home.locationEncrypted,
      timezone: home.timezone,
      activatedAt: now,
    };
    await tx.environmentHomeDay.upsert({
      where: { userId_date: { userId, date } },
      create: { userId, date, ...day },
      update: day,
    });
    await tx.user.update({
      where: { id: userId },
      data: {
        environmentActiveHomeId: home.id,
        homeLocationEncrypted: home.locationEncrypted,
        homeTimezone: home.timezone,
        homeSince: now,
      },
    });
    await auditLog("environment.home.activate", {
      userId,
      client: tx,
      ipAddress: options.ipAddress ?? null,
      details: {
        homeId: home.id,
        previousHomeId: user.environmentActiveHomeId,
      },
    });
    return {
      outcome: "activated" as const,
      activeHomeId: home.id,
      activatedAt: now,
    };
  });
}

/**
 * Remove a saved home that is not active. The days it counted for keep their
 * own sealed copy of the place, so the history does not change.
 */
export async function removeHome(
  userId: string,
  homeId: string,
): Promise<"removed" | "not_found" | "active"> {
  return prisma.$transaction(async (tx) => {
    const [home, user] = await Promise.all([
      tx.environmentHome.findFirst({
        where: { id: homeId, userId },
        select: { id: true },
      }),
      tx.user.findUnique({
        where: { id: userId },
        select: { environmentActiveHomeId: true },
      }),
    ]);
    if (!home) return "not_found" as const;
    if (user?.environmentActiveHomeId === home.id) return "active" as const;
    await tx.environmentHome.delete({ where: { id: home.id } });
    return "removed" as const;
  });
}
