/**
 * Cycle-tracking per-user settings row.
 *
 * `CycleProfile` is a 1:1 settings row (one per user, `@@unique(userId)`)
 * that holds the goal + prediction / privacy preferences. There is no
 * onboarding step that creates it eagerly; a cycle surface the module gate
 * admitted upserts a default row on first access, and the settings read
 * (`readCycleProfile`) answers the defaults without writing them. The default goal is `GENERAL_HEALTH`
 * — the inclusive, conception-framing-free default — and
 * `sensitiveCategoryEncryption` defaults ON for this category given the
 * reproductive-health threat model.
 */
import { prisma } from "@/lib/db";
import type { CycleProfile, Prisma } from "@/generated/prisma/client";

/**
 * The user's `CycleProfile` for a read: the stored row, else the defaults a
 * first write would store, without writing them. The defaults mirror the
 * schema's; `cycle-routes.test.ts` holds the two together.
 */
export async function readCycleProfile(userId: string): Promise<CycleProfile> {
  const stored = await prisma.cycleProfile.findUnique({ where: { userId } });
  if (stored) return stored;
  const now = new Date();
  return {
    id: "",
    userId,
    goal: "GENERAL_HEALTH",
    cycleTrackingEnabled: null,
    typicalCycleLength: null,
    typicalPeriodLength: null,
    lutealPhaseLength: null,
    secondarySymptom: "MUCUS",
    predictionEnabled: true,
    rawChartMode: false,
    discreetNotifications: false,
    sensitiveCategoryEncryption: true,
    pregnancyEncrypted: null,
    postpartumWeeks: 12,
    dataDeletedAt: null,
    dataDeletionMark: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Return the user's `CycleProfile`, creating a default row on first
 * access. Idempotent + race-safe: the `(userId)` unique lets the upsert
 * collapse concurrent first-reads to a single row (a second caller's
 * `create` loses the race and falls through to the no-op update).
 */
export async function getOrCreateCycleProfile(
  userId: string,
  db: Pick<Prisma.TransactionClient, "cycleProfile"> = prisma,
): Promise<CycleProfile> {
  return db.cycleProfile.upsert({
    where: { userId },
    // Field-by-field create (no mass assignment): every default is the
    // schema default, spelled out so the row shape is explicit at the
    // call site.
    create: { userId },
    // No-op on an existing row — `update: {}` keeps the upsert a pure
    // get-or-create without touching the stored preferences.
    update: {},
  });
}
