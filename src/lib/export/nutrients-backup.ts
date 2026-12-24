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
  // And the keys of deleted meals whose tombstones are purged.
  const mealKeys = await ctx.prisma.mealImportKey.findMany({
    where: { userId: ctx.userId },
    orderBy: [{ createdAt: "asc" }, { source: "asc" }, { externalId: "asc" }],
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
        deletedByPersonAt: m.deletedByPersonAt?.toISOString() ?? null,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
      })),
      mealImportKeys: mealKeys.map((k) => ({
        source: k.source,
        externalId: k.externalId,
        createdAt: k.createdAt.toISOString(),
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
    counts: {
      nutrientDays: nutrientDays.length,
      mealEntries: meals.length,
      mealImportKeys: mealKeys.length,
    },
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
  // The ledger is what the file says was deleted: replaced, like the rest.
  const keys = await ctx.tx.mealImportKey.deleteMany({
    where: { userId: ctx.ownerId },
  });
  ctx.cleared.mealImportKeys = keys.count;
}

export async function restoreMealEntries(ctx: RestoreContext): Promise<void> {
  const { tx, ownerId, payload, skips } = ctx;
  if (payload.mealImportKeys.length > 0) {
    await tx.mealImportKey.createMany({
      data: payload.mealImportKeys.map((k) => ({
        userId: ownerId,
        source: k.source,
        externalId: k.externalId,
        createdAt: new Date(k.createdAt),
      })),
      skipDuplicates: true,
    });
  }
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
      deletedByPersonAt: m.deletedByPersonAt
        ? new Date(m.deletedByPersonAt)
        : null,
      createdAt: new Date(m.createdAt),
      updatedAt: new Date(m.updatedAt),
    })),
    skipDuplicates: true,
  });
  recordUnknownKeys(skips, "mealCiphertext", unopened, unopened);
  if (
    payload.mealEntries.some(
      (m) => m.deletedAt && !m.sourceDeletedAt && !m.deletedByPersonAt,
    )
  ) {
    await stampPersonDeletions(tx, ownerId);
  }
}

/**
 * A file written before 1.51 does not say who deleted a meal. On the instance
 * it was deleted on, the audit log does: every deletion the person makes names
 * its meal there, and the restore leaves the log alone. The rule of migration
 * 0728. Elsewhere the tombstone stays unplaced: it refuses the source's
 * re-post for as long as it stands and is then forgotten.
 */
async function stampPersonDeletions(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "meal_entries" m SET "deleted_by_person_at" = m."deleted_at"
      FROM (
        SELECT DISTINCT
               substring(a."details" from '"mealId":"([^"]+)"') AS "meal_id"
          FROM "audit_logs" a
         WHERE a."user_id" = ${userId}
           AND a."action" = 'nutrition.meals.delete'
      ) d
     WHERE m."id" = d."meal_id"
       AND m."user_id" = ${userId}
       AND m."deleted_at" IS NOT NULL
       AND m."source_deleted_at" IS NULL
       AND m."deleted_by_person_at" IS NULL`;
}
