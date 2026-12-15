/**
 * What each integration keeps out of the sync (#1814), with both backup ends
 * in one file. Without the rules a restore would let the next sync write the
 * excluded readings again; the readings a range hid travel as the person's
 * own deletions with the measurements (`deletedByPersonAt`).
 */
import type {
  BackupExportContext,
  BackupExportPart,
} from "@/lib/export/export-context";
import type { RestoreContext } from "@/lib/export/restore-context";

// ── Export ───────────────────────────────────────────────────────────────────

export async function buildSyncExclusionsBackupPart(
  ctx: BackupExportContext,
): Promise<BackupExportPart> {
  const rules = await ctx.prisma.syncExclusion.findMany({
    where: { userId: ctx.userId },
    orderBy: [
      { source: "asc" },
      { type: "asc" },
      { createdAt: "asc" },
      { id: "asc" },
    ],
  });
  return {
    section: {
      syncExclusions: rules.map((r) => ({
        source: r.source,
        type: r.type,
        fromAt: r.fromAt?.toISOString() ?? null,
        toAt: r.toAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
    },
    counts: { syncExclusions: rules.length },
  };
}

// ── Restore ──────────────────────────────────────────────────────────────────

export async function clearSyncExclusions(ctx: RestoreContext): Promise<void> {
  const rules = await ctx.tx.syncExclusion.deleteMany({
    where: { userId: ctx.ownerId },
  });
  ctx.cleared.syncExclusions = rules.count;
}

export async function restoreSyncExclusions(
  ctx: RestoreContext,
): Promise<void> {
  const { tx, ownerId, payload } = ctx;
  if (payload.syncExclusions.length === 0) return;
  await tx.syncExclusion.createMany({
    data: payload.syncExclusions.map((r) => ({
      userId: ownerId,
      source: r.source,
      type: r.type,
      fromAt: r.fromAt ? new Date(r.fromAt) : null,
      toAt: r.toAt ? new Date(r.toAt) : null,
      ...(r.createdAt ? { createdAt: new Date(r.createdAt) } : {}),
    })),
    // A file from before the unique index may hold one rule twice.
    skipDuplicates: true,
  });
}
