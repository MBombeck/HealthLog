/**
 * What ends when a managed profile is handed over to its own person.
 *
 * Until the claim nobody but its guardians could act on the profile, so every
 * standing link, credential, channel and connection on it was set up by a
 * guardian. The new owner never chose any of them and cannot be expected to
 * go looking. The rule is therefore one sentence: whatever opens the record
 * to somebody, sends something out of it, or holds a key to a guardian's
 * archive or folder ends with the claim, whoever set it up, and the new owner
 * sets up what they want.
 *
 * What the profile recorded stays, and so do the settings that only describe
 * how the record is kept. The device and data connections (Withings, Oura,
 * Nightscout and the others) stay too: they only bring readings in, their
 * permissions are read-only and no request carries anything of the record, so
 * they show a former guardian nothing. Ending them would silently stop a
 * sync the person relies on. The new owner finds them under Integrations.
 *
 * It matters most for what lay dormant. A managed profile is never notified
 * itself and never uses AI keys of its own, so a channel or a provider stored
 * on it does nothing until the marker is gone, and would then start sending
 * the new owner's data to an address they have never seen.
 *
 * `src/__tests__/handover-standing-access-guard.test.ts` derives the
 * candidates from the Prisma schema and fails when one is neither ended here
 * nor listed below with a reason.
 */
import { Prisma } from "@/generated/prisma/client";
import { auditLog } from "@/lib/auth/audit";
import { credentialRevocations } from "@/lib/auth/credential-revocations";
import { resolveWipeDelegate } from "@/lib/data-wipe/wipe-delegates";
import { USER_RESET } from "@/lib/data-wipe/wipe-plan";
import { stripSignedOutDevicePush } from "@/lib/devices/signed-out-push";
import { voidWalletPassesWhere } from "@/lib/emergency-card/wallet-pass/void";

/** Models whose rows on the profile are deleted at the claim. */
export const HANDOVER_DELETED_MODELS = [
  // Where notifications go.
  "NotificationChannel",
  "PushSubscription",
  "TelegramPromptContext",
  "TelegramScheduledDeletion",
  // Archives and folders outside HealthLog, each with a guardian's credential.
  "DocumentSourceConnection",
  "DocumentFolderSource",
  "HealthConnectRemoteSource",
  // Connects a guardian started and has not finished. Finished connections
  // stay; one completed after the claim would be new.
  "WithingsOAuthState",
  "WhoopOAuthState",
  "WhoopConnectTicket",
  "GoogleHealthOAuthState",
  "HealthConnectPairing",
] as const;

/** `User` columns set back to their reset value (`USER_RESET`) at the claim. */
export const HANDOVER_RESET_COLUMNS = [
  // Telegram keeps its bot and chat on the account row.
  "telegramBotToken",
  "telegramChatId",
  "telegramEnabled",
  // Where AI requests go, and on whose account.
  "aiProvider",
  "aiModel",
  "aiLocalBaseUrl",
  "aiLocalModel",
  "aiLocalKeyEncrypted",
  "aiAnthropicKeyEncrypted",
  "aiOpenaiKeyEncrypted",
  "aiCompatBaseUrl",
  "aiCompatKeyEncrypted",
  "aiCompatModel",
  "aiProviderChain",
  "aiNamedChains",
  "aiCoachBudgets",
  "aiResponseTimeoutSeconds",
  "managedAiSource",
  "managedAiGuardianId",
  "managedAiChainId",
  "codexAccessTokenEncrypted",
  "codexRefreshTokenEncrypted",
  "codexTokenExpiresAt",
  "codexConnectedAt",
  "codexConnectionStatus",
  "useCentralCodex",
  // Standing instructions a guardian gave for the profile.
  "documentsAutoAiRead",
  "reportScheduleJson",
] as const satisfies readonly (keyof typeof USER_RESET)[];

/**
 * What a guardian acknowledged and went through on the person's behalf. The
 * claim takes it back, and the person gives both themselves.
 */
export const HANDOVER_REGIVEN_RESET = {
  disclaimerAcknowledgedAt: null,
  disclaimerAcknowledgedVersion: null,
  onboardingCompletedAt: null,
} as const satisfies Prisma.UserUpdateInput;

type Transaction = Prisma.TransactionClient;

/** The links that open the record without signing in, each with its audit. */
async function endOpenLinks(
  tx: Transaction,
  profileId: string,
  now: Date,
): Promise<void> {
  const open = {
    where: { userId: profileId, revokedAt: null },
    data: { revokedAt: now },
  };
  const ended = [
    [
      "share-link.revoke.handover",
      await tx.clinicianShareLink.updateMany(open),
    ],
    ["cycle.feed.revoke.handover", await tx.cycleCalendarFeed.updateMany(open)],
    ["care.feed.revoke.handover", await tx.careCalendarFeed.updateMany(open)],
    [
      "emergency-card.link.revoke.handover",
      await tx.emergencyCardLink.updateMany(open),
    ],
  ] as const;
  for (const [action, { count }] of ended) {
    if (count === 0) continue;
    await auditLog(action, {
      userId: profileId,
      details: { revoked: count },
      client: tx,
    });
  }
}

/** Set the listed columns back; answers the names of those that held a value. */
async function resetColumns(
  tx: Transaction,
  profileId: string,
): Promise<string[]> {
  const select = Object.fromEntries(
    HANDOVER_RESET_COLUMNS.map((column) => [column, true]),
  ) as Prisma.UserSelect;
  const row = (await tx.user.findUnique({
    where: { id: profileId },
    select,
  })) as Record<string, unknown> | null;
  if (!row) return [];
  const held = HANDOVER_RESET_COLUMNS.filter((column) => {
    const reset: unknown = USER_RESET[column];
    return row[column] !== (reset === Prisma.DbNull ? null : reset);
  });
  if (held.length === 0) return held;
  await tx.user.update({
    where: { id: profileId },
    data: Object.fromEntries(
      held.map((column) => [column, USER_RESET[column]]),
    ) as Prisma.UserUpdateInput,
    select: { id: true },
  });
  return held;
}

/**
 * Whether a copy being restored holds a former guardian's setup, and since
 * when that has ended: the restore then leaves it out, that is the columns
 * above, the ones the person gives themselves, the consent and every model in
 * `HANDOVER_DELETED_MODELS` a copy carries. Null when the copy may bring back
 * everything it holds.
 *
 * A copy says itself whether the record was a managed profile when it was
 * written (`managedProfile` in the payload). Nothing has to be remembered
 * about the claim then: it holds after the person or an admin erased
 * everything, in another account, and whatever the clocks said. A copy from
 * before 1.50.3 does not say it and is dated against the claim instead.
 *
 * The row lock comes first. A claim that is committing finishes before the
 * question is asked, and one that starts later waits for the restore and then
 * clears what it wrote.
 */
export async function guardianSetupEndedAt(
  tx: Transaction,
  ownerId: string,
  copy: { exportedAt: string; managedProfile?: boolean },
): Promise<Date | null> {
  await tx.$queryRaw`
    SELECT 1 AS locked FROM "users" WHERE "id" = ${ownerId} FOR NO KEY UPDATE
  `;
  if (copy.managedProfile === undefined) {
    return claimedSince(tx, ownerId, copy.exportedAt);
  }
  if (!copy.managedProfile) return null;
  const owner = await tx.user.findUniqueOrThrow({
    where: { id: ownerId },
    select: { managedProfileAt: true },
  });
  return owner.managedProfileAt === null ? new Date() : null;
}

/**
 * When the record's person claimed it after a copy of it was written, else
 * null. A copy read while the claim was committing is stamped just after it,
 * hence the minute; nobody has set up anything of their own by then. The
 * claim is on the profile's own trail as well: before 1.50.3 a guardian who
 * erased their data took the handover row they made with them.
 */
async function claimedSince(
  tx: Transaction,
  ownerId: string,
  exportedAt: string,
): Promise<Date | null> {
  const since = { gte: new Date(new Date(exportedAt).getTime() - 60_000) };
  const handover = await tx.managedProfileHandover.findFirst({
    where: { profileId: ownerId, usedAt: since },
    select: { usedAt: true },
  });
  if (handover) return handover.usedAt;
  const entry = await tx.auditLog.findFirst({
    where: {
      userId: ownerId,
      action: "managed_profile.claimed",
      createdAt: since,
    },
    select: { createdAt: true },
  });
  return entry?.createdAt ?? null;
}

/**
 * End every standing access on the profile, inside the claim's transaction.
 * The audit rows carry counts, model names and column names, never a value.
 */
export async function endStandingAccessAtHandover(
  tx: Transaction,
  profileId: string,
  now: Date = new Date(),
): Promise<void> {
  // First, so a Wallet pass is stamped with this reason and not with the
  // credential reset's; the void-push cron tells the devices that hold it.
  await voidWalletPassesWhere(tx, { userId: profileId }, "HANDOVER", now);
  await endOpenLinks(tx, profileId, now);
  // Every other credential an account can hold, by the same list a password
  // change runs. The profile has none today; a kind added to that list ends
  // here without being remembered.
  for (const revoke of credentialRevocations(tx, profileId)) await revoke;
  await stripSignedOutDevicePush(tx, profileId);

  const models: Record<string, number> = {};
  for (const model of HANDOVER_DELETED_MODELS) {
    const { count } = await resolveWipeDelegate(tx, model).deleteMany({
      where: { userId: profileId },
    });
    if (count > 0) models[model] = count;
  }
  const columns = await resetColumns(tx, profileId);
  if (Object.keys(models).length === 0 && columns.length === 0) return;
  await auditLog("managed_profile.handover.connections_ended", {
    userId: profileId,
    details: { models, columns },
    client: tx,
  });
}
