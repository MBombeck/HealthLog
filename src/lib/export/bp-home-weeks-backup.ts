/**
 * The guided home blood pressure weeks, with both backup ends in one file.
 * The readings travel with the measurements and the means are worked out from
 * them again, so a restored week shows what it showed before.
 */
import {
  bpWeekZoneChanges,
  noteBpWeekZone,
} from "@/lib/bp-home-week/zone-history";
import type {
  BackupExportContext,
  BackupExportPart,
} from "@/lib/export/export-context";
import type { RestoreContext } from "@/lib/export/restore-context";
import { dateOnlyKey, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";

export async function buildBpHomeWeeksBackupPart(
  ctx: BackupExportContext,
): Promise<BackupExportPart> {
  const weeks = await ctx.prisma.bpHomeWeek.findMany({
    where: { userId: ctx.userId },
    orderBy: [{ startDay: "desc" }, { createdAt: "desc" }, { id: "asc" }],
  });
  return {
    section: {
      bpHomeWeeks: weeks.map((w) => ({
        id: w.id,
        startDay: dateOnlyKey(w.startDay),
        plannedDays: w.plannedDays,
        timeZone: w.timeZone,
        zoneChanges: bpWeekZoneChanges(w.zoneChanges).map((change) => ({
          at: change.at.toISOString(),
          timeZone: change.timeZone,
        })),
        morningHour: w.morningHour,
        eveningHour: w.eveningHour,
        reminders: w.reminders,
        cancelledAt: w.cancelledAt?.toISOString() ?? null,
        createdAt: w.createdAt.toISOString(),
        updatedAt: w.updatedAt.toISOString(),
      })),
    },
    counts: { bpHomeWeeks: weeks.length },
  };
}

export async function clearBpHomeWeeks(ctx: RestoreContext): Promise<void> {
  const weeks = await ctx.tx.bpHomeWeek.deleteMany({
    where: { userId: ctx.ownerId },
  });
  ctx.cleared.bpHomeWeeks = weeks.count;
}

export async function restoreBpHomeWeeks(ctx: RestoreContext): Promise<void> {
  const { tx, ownerId, payload } = ctx;
  if (payload.bpHomeWeeks.length === 0) return;
  // The account's own weeks are cleared, so an id still taken is another
  // account's (a file restored into a second one): that week gets a new id.
  const taken = new Set(
    (
      await tx.bpHomeWeek.findMany({
        where: { id: { in: payload.bpHomeWeeks.map((w) => w.id) } },
        select: { id: true },
      })
    ).map((w) => w.id),
  );
  await tx.bpHomeWeek.createMany({
    data: payload.bpHomeWeeks.map((w) => ({
      ...(taken.has(w.id) ? {} : { id: w.id }),
      userId: ownerId,
      startDay: dayKeyAsUtcMidnight(w.startDay),
      plannedDays: w.plannedDays,
      timeZone: w.timeZone,
      zoneChanges: w.zoneChanges.map((change) => ({
        at: new Date(change.at).toISOString(),
        timeZone: change.timeZone,
      })),
      morningHour: w.morningHour,
      eveningHour: w.eveningHour,
      reminders: w.reminders,
      cancelledAt: w.cancelledAt ? new Date(w.cancelledAt) : null,
      createdAt: new Date(w.createdAt),
      ...(w.updatedAt ? { updatedAt: new Date(w.updatedAt) } : {}),
    })),
  });
  // The profile may have moved since the file was written.
  await noteBpWeekZone(tx, ownerId, new Date());
}
