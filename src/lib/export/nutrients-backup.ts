/**
 * The nutrient day totals and the meal entries (#1116), with both backup ends
 * in one file.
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

// ── Export ───────────────────────────────────────────────────────────────────

/**
 * Nutrient day totals were absent from every export path, which contradicted
 * the schema's own reason for denormalising the unit column ("rows stay
 * self-describing in exports even if the catalog ever drifts"). `source` is
 * part of the composite PK, so it has to ride along or a restore cannot tell
 * a manual water entry from a synced day total. The table carries no
 * tombstone, so both purposes read the same shape. `externalSourceVersion`
 * is the source's own version marker, stored so the sync can replay it back
 * unchanged; `createdAt` is when the day first arrived. Neither can be
 * rebuilt after a restore.
 */
export async function buildNutrientsBackupPart(
  ctx: BackupExportContext,
): Promise<BackupExportPart> {
  const nutrientDays = await ctx.prisma.nutrientIntakeDay.findMany({
    where: { userId: ctx.userId },
    select: {
      day: true,
      nutrient: true,
      amount: true,
      unit: true,
      source: true,
      externalSourceVersion: true,
      computedAt: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: [{ day: "desc" }, { nutrient: "asc" }, { source: "asc" }],
  });
  // Meals: the name travels sealed on a disaster-recovery file and readable
  // on a portable one, the imaging rule. Tombstones ride along, so a restore
  // keeps a deleted meal deleted when the source posts it again.
  const meals = await ctx.prisma.mealEntry.findMany({
    where: { userId: ctx.userId },
    orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
  });
  return {
    section: {
      mealEntries: meals.map((m) => ({
        id: m.id,
        occurredAt: m.occurredAt.toISOString(),
        endedAt: m.endedAt?.toISOString() ?? null,
        ...(ctx.disasterRecovery
          ? { nameEncrypted: encodeSealedBytes(m.nameEncrypted) }
          : { name: openSealedBytesForExport(m.nameEncrypted, "meal name") }),
        mealType: m.mealType,
        source: m.source,
        sourceApp: m.sourceApp,
        externalId: m.externalId,
        nutrients: m.nutrients,
        deletedAt: m.deletedAt?.toISOString() ?? null,
        sourceDeletedAt: m.sourceDeletedAt?.toISOString() ?? null,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      })),
      nutrientDays: nutrientDays.map((n) => ({
        day: n.day,
        nutrient: n.nutrient,
        amount: n.amount,
        unit: n.unit,
        source: n.source,
        externalSourceVersion: n.externalSourceVersion,
        computedAt: n.computedAt?.toISOString() ?? null,
        createdAt: n.createdAt.toISOString(),
        // The day's last write, for the disaster-recovery file, which gives
        // the account back as it was.
        ...(ctx.disasterRecovery
          ? { updatedAt: n.updatedAt.toISOString() }
          : {}),
      })),
    },
    counts: { nutrientDays: nutrientDays.length, mealEntries: meals.length },
  };
}

// ── Restore ──────────────────────────────────────────────────────────────────

/**
 * The export has written nutrient day totals since v1.29 and nothing here
 * used to read them back: water and vitamin history was carried in the file,
 * discarded on restore, and the restore reported success.
 */
export async function clearNutrientDays(ctx: RestoreContext): Promise<void> {
  const nutrientDays = await ctx.tx.nutrientIntakeDay.deleteMany({
    where: { userId: ctx.ownerId },
  });
  ctx.cleared.nutrientDays = nutrientDays.count;
}

export async function restoreNutrientDays(ctx: RestoreContext): Promise<void> {
  const { tx, ownerId, payload } = ctx;
  if (payload.nutrientDays.length === 0) return;
  await tx.nutrientIntakeDay.createMany({
    data: payload.nutrientDays.map((n) => ({
      userId: ownerId,
      day: n.day,
      nutrient: n.nutrient,
      amount: n.amount,
      unit: n.unit,
      source: n.source,
      externalSourceVersion: n.externalSourceVersion ?? null,
      computedAt: n.computedAt ? new Date(n.computedAt) : null,
      ...(n.createdAt ? { createdAt: new Date(n.createdAt) } : {}),
      ...(n.updatedAt ? { updatedAt: new Date(n.updatedAt) } : {}),
    })),
  });
}

export async function clearMealEntries(ctx: RestoreContext): Promise<void> {
  const meals = await ctx.tx.mealEntry.deleteMany({
    where: { userId: ctx.ownerId },
  });
  ctx.cleared.mealEntries = meals.count;
}

export async function restoreMealEntries(ctx: RestoreContext): Promise<void> {
  const { tx, ownerId, payload, skips } = ctx;
  if (payload.mealEntries.length === 0) return;
  const unopened: string[] = [];
  await tx.mealEntry.createMany({
    data: payload.mealEntries.map((m) => ({
      id: m.id,
      userId: ownerId,
      occurredAt: new Date(m.occurredAt),
      endedAt: m.endedAt ? new Date(m.endedAt) : null,
      nameEncrypted: sealBytesForRestore(
        m.nameEncrypted,
        m.name,
        `mealEntries.${m.id}.nameEncrypted`,
        unopened,
      ),
      mealType: m.mealType,
      source: m.source,
      sourceApp: m.sourceApp ?? null,
      externalId: m.externalId,
      nutrients: m.nutrients as Prisma.InputJsonValue,
      deletedAt: m.deletedAt ? new Date(m.deletedAt) : null,
      sourceDeletedAt: m.sourceDeletedAt ? new Date(m.sourceDeletedAt) : null,
      createdAt: new Date(m.createdAt),
      updatedAt: new Date(m.updatedAt),
    })),
    skipDuplicates: true,
  });
  recordUnknownKeys(skips, "mealCiphertext", unopened, unopened);
}
