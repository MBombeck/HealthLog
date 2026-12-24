/**
 * The screen-time days, with both backup ends in one file. The day figures
 * themselves are measurements and travel with them; this carries what the
 * minutes went to.
 */
import type { Prisma } from "@/generated/prisma/client";
import type {
  BackupExportContext,
  BackupExportPart,
} from "@/lib/export/export-context";
import type { RestoreContext } from "@/lib/export/restore-context";
import {
  encodeSealedBytes,
  openSealedBytesForExport,
  sealBytesForRestore,
} from "@/lib/export/sealed-text";
import { recordUnknownKeys } from "@/lib/export/restore-skips";
import { dateOnlyKey, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { SCREEN_TIME_CATEGORIES } from "@/lib/screen-time/categories";
import {
  foldScreenTimeFigures,
  screenTimeDayCounts,
} from "@/lib/screen-time/day-rule";

const CATEGORY_SET: ReadonlySet<string> = new Set(SCREEN_TIME_CATEGORIES);

// ── Export ───────────────────────────────────────────────────────────────────

/** The per-app list of a portable file, or null when there is none. */
function openApps(sealed: Uint8Array | null): unknown[] | null {
  const text = openSealedBytesForExport(sealed, "screen-time apps");
  if (text === null) return null;
  try {
    const apps: unknown = JSON.parse(text);
    return Array.isArray(apps) ? apps : null;
  } catch {
    return null;
  }
}

export async function buildScreenTimeBackupPart(
  ctx: BackupExportContext,
): Promise<BackupExportPart> {
  const rows = await ctx.prisma.screenTimeDay.findMany({
    where: { userId: ctx.userId },
    orderBy: [{ day: "desc" }, { id: "asc" }],
  });
  // One rule with `GET /api/screen-time` (`day-rule.ts`): a day whose
  // screen time the person deleted leaves the file too, with its categories
  // and app names; a day whose figure lost its id in a portable restore
  // still travels.
  const figures =
    rows.length === 0
      ? []
      : await ctx.prisma.measurement.findMany({
          where: {
            userId: ctx.userId,
            type: "SCREEN_TIME",
            source: "HEALTH_CONNECT",
          },
          // Totally ordered, like every read of the export.
          orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
          select: {
            type: true,
            value: true,
            externalId: true,
            measuredAt: true,
            timeZone: true,
            deletedAt: true,
          },
        });
  const timezone =
    rows.length === 0
      ? "UTC"
      : ((
          await ctx.prisma.user.findUnique({
            where: { id: ctx.userId },
            select: { timezone: true },
          })
        )?.timezone ?? "UTC");
  const byDay = foldScreenTimeFigures(figures, timezone);
  const days = rows.filter((d) =>
    screenTimeDayCounts(dateOnlyKey(d.day), byDay),
  );
  return {
    section: {
      screenTimeDays: days.map((d) => ({
        day: dateOnlyKey(d.day),
        partial: d.partial,
        computedAt: d.computedAt.toISOString(),
        categories: d.categories,
        // The app level as the account holds it: sealed for disaster
        // recovery, readable on a portable file, the meal-name rule.
        ...(ctx.disasterRecovery
          ? { appsEncrypted: encodeSealedBytes(d.appsEncrypted) }
          : { apps: openApps(d.appsEncrypted) }),
        createdAt: d.createdAt.toISOString(),
        updatedAt: d.updatedAt.toISOString(),
      })),
    },
    counts: { screenTimeDays: days.length },
  };
}

// ── Restore ──────────────────────────────────────────────────────────────────

export async function clearScreenTimeDays(ctx: RestoreContext): Promise<void> {
  const days = await ctx.tx.screenTimeDay.deleteMany({
    where: { userId: ctx.ownerId },
  });
  ctx.cleared.screenTimeDays = days.count;
}

export async function restoreScreenTimeDays(
  ctx: RestoreContext,
): Promise<void> {
  const { tx, ownerId, payload, skips } = ctx;
  if (payload.screenTimeDays.length === 0) return;
  // Turning the phone's app switch off deleted every app name; a file taken
  // before must not bring them back while it stays off.
  const owner = await tx.user.findUnique({
    where: { id: ownerId },
    select: { screenTimeAppLevel: true },
  });
  const appsAllowed = owner?.screenTimeAppLevel !== false;
  const unopened: string[] = [];
  await tx.screenTimeDay.createMany({
    data: payload.screenTimeDays.map((d) => ({
      userId: ownerId,
      day: dayKeyAsUtcMidnight(d.day),
      partial: d.partial,
      computedAt: new Date(d.computedAt),
      // Only the closed set: a file cannot place arbitrary keys in the row.
      categories: Object.fromEntries(
        Object.entries(d.categories).filter(
          ([key, minutes]) =>
            CATEGORY_SET.has(key) && Number.isFinite(minutes) && minutes > 0,
        ),
      ) as Prisma.InputJsonValue,
      appsEncrypted: appsAllowed
        ? sealBytesForRestore(
            d.appsEncrypted,
            d.apps ? JSON.stringify(d.apps) : null,
            `screenTimeDays.${d.day}.appsEncrypted`,
            unopened,
          )
        : null,
      ...(d.createdAt ? { createdAt: new Date(d.createdAt) } : {}),
      ...(d.updatedAt ? { updatedAt: new Date(d.updatedAt) } : {}),
    })),
    skipDuplicates: true,
  });
  recordUnknownKeys(skips, "screenTimeCiphertext", unopened, unopened);
}
