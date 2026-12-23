/**
 * What ends when a managed profile is handed over to its own person.
 *
 * Until the claim nobody but its guardians could act on the profile, so every
 * standing link, credential, channel and connection on it was set up by a
 * guardian. The new owner never chose any of them and cannot be expected to
 * go looking. The rule is therefore one sentence: whatever opens the record
 * to somebody, sends something out of it, or feeds it from an account outside
 * HealthLog ends with the claim, whoever set it up, and the new owner sets up
 * what they want. What the profile recorded stays, and so do its settings
 * that only describe how the record is kept.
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
  "HealthConnectRemoteSource",
  // Provider accounts, and connects that were started and not finished.
  "WithingsConnection",
  "WithingsOAuthState",
  "WhoopConnection",
  "WhoopOAuthState",
  "WhoopConnectTicket",
  "GoogleHealthConnection",
  "GoogleHealthOAuthState",
  "IntegrationStatus",
  "IntegrationWatch",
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
  // Provider accounts and apps kept on the account row.
  "withingsClientIdEncrypted",
  "withingsClientSecretEncrypted",
  "whoopClientIdEncrypted",
  "whoopClientSecretEncrypted",
  "googleHealthClientIdEncrypted",
  "googleHealthClientSecretEncrypted",
  "nightscoutUrlEncrypted",
  "nightscoutTokenEncrypted",
  "nightscoutAllowPrivateHost",
  "dawarichUrlEncrypted",
  "dawarichApiKeyEncrypted",
  "dawarichPrefsEncrypted",
  "dawarichAllowPrivateHost",
  "garminApiKeyEncrypted",
  "garminRegion",
  "garminConnectedAt",
  "garminKeyExpiresAt",
  "garminBackfillProgress",
  "garminBackfillCompletedAt",
  "polarAccessTokenEncrypted",
  "polarUserIdEncrypted",
  "polarClientIdEncrypted",
  "polarClientSecretEncrypted",
  "ouraAccessTokenEncrypted",
  "ouraRefreshTokenEncrypted",
  "ouraClientIdEncrypted",
  "ouraClientSecretEncrypted",
  "ouraScopeDenied",
  "ouraBackfillProgress",
  "ouraBackfillCompletedAt",
  "ouraUserId",
  "stravaClientIdEncrypted",
  "stravaClientSecretEncrypted",
  "stravaAccessTokenEncrypted",
  "stravaRefreshTokenEncrypted",
  "stravaAthleteId",
  "stravaLastActivityAt",
  "stravaBackfillCompletedAt",
  "stravaBackfillResumeBefore",
  "clientAppSharedBy",
] as const satisfies readonly (keyof typeof USER_RESET)[];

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
