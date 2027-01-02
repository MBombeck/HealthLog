/**
 * Ending an OAuth connection: tell the provider where it listens, drop the
 * grant, audit it, and park the integration at `disconnected`. One
 * implementation for the person's own disconnect (`POST
 * /api/<provider>/disconnect`) and a guardian's for a managed profile
 * (`POST /api/record-settings/integrations/<provider>/disconnect`). Imported
 * data stays; a reconnect resumes the sync.
 *
 * The audit row is filed under the record; when a guardian acts, `auditLog`
 * reads the guardian off the request and records them as the actor.
 */
import { prisma } from "@/lib/db";
import { auditLog } from "@/lib/auth/audit";
import { decrypt } from "@/lib/crypto";
import { getEvent } from "@/lib/logging/context";
import { markDisconnected } from "@/lib/integrations/status";
import { unsubscribeWebhook } from "@/lib/withings/client";
import {
  WITHINGS_NOTIFY_APPLIS,
  getWithingsLegacyWebhookCallbackUrl,
  getWithingsWebhookCallbackUrl,
} from "@/lib/withings/webhook-subscription";
import { stravaOAuth } from "@/lib/strava/oauth";
import {
  STRAVA_DISCONNECTED,
  getStravaConnection,
} from "@/lib/strava/credentials";
import { OURA_DISCONNECTED } from "@/lib/oura/credentials";
import type { OAuthKitProvider } from "./token";
import { otherHoldersOfAccount } from "./account-link";
import { releaseSharedClientApp } from "./connect-target";

export type DisconnectOutcome = "disconnected" | "not_connected";

/** The audit action each provider has always filed a disconnect under. */
const AUDIT_ACTION: Record<OAuthKitProvider, string> = {
  withings: "withings.disconnect",
  whoop: "whoop.disconnect",
  "google-health": "google_health.disconnect",
  oura: "oura.disconnect",
  polar: "polar.disconnect",
  strava: "strava.disconnect",
};

async function dropGrant(
  provider: OAuthKitProvider,
  userId: string,
): Promise<boolean> {
  switch (provider) {
    case "withings": {
      const connection = await prisma.withingsConnection.findUnique({
        where: { userId },
      });
      if (!connection) return false;
      // Withings keeps calling a subscribed URL after the grant is gone, so
      // the subscriptions go first. Best effort: a refused unsubscribe must
      // not keep the person connected. A subscription belongs to the Withings
      // account, not to this record: while another record still holds the
      // same account (a pair linked before callbacks refused a second
      // holder), it is left in place, or that record would stop hearing.
      const sharedWith = await otherHoldersOfAccount(
        "withings",
        connection.withingsUserId,
        userId,
      );
      if (sharedWith.length > 0) {
        getEvent()?.addWarning(
          "withings: webhook subscriptions kept, account held by another record",
        );
      } else {
        try {
          const accessToken = decrypt(connection.accessToken);
          // Both callback forms: a subscription from before v1.4.25 still
          // carries the secret in the query.
          const callbackUrls = [
            getWithingsWebhookCallbackUrl(),
            getWithingsLegacyWebhookCallbackUrl(),
          ].filter((url): url is string => url !== null);
          for (const callbackUrl of callbackUrls) {
            for (const appli of WITHINGS_NOTIFY_APPLIS) {
              try {
                await unsubscribeWebhook(accessToken, callbackUrl, appli);
              } catch {
                // Already gone, or the token expired; the delete below stands.
              }
            }
          }
        } catch {
          // An undecryptable token cannot unsubscribe anything.
        }
      }
      await prisma.withingsConnection.delete({ where: { userId } });
      return true;
    }
    case "whoop": {
      const connection = await prisma.whoopConnection.findUnique({
        where: { userId },
      });
      if (!connection) return false;
      await prisma.whoopConnection.delete({ where: { userId } });
      return true;
    }
    case "google-health": {
      const connection = await prisma.googleHealthConnection.findUnique({
        where: { userId },
      });
      if (!connection) return false;
      await prisma.googleHealthConnection.delete({ where: { userId } });
      return true;
    }
    case "oura": {
      const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { ouraAccessTokenEncrypted: true },
      });
      if (!row?.ouraAccessTokenEncrypted) return false;
      await prisma.user.update({
        where: { id: userId },
        data: OURA_DISCONNECTED,
      });
      return true;
    }
    case "polar": {
      const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { polarAccessTokenEncrypted: true },
      });
      if (!row?.polarAccessTokenEncrypted) return false;
      await prisma.user.update({
        where: { id: userId },
        data: { polarAccessTokenEncrypted: null, polarUserIdEncrypted: null },
      });
      return true;
    }
    case "strava": {
      const connection = await getStravaConnection(userId);
      if (!connection) return false;
      // Strava keeps the app authorised until it is told otherwise. The
      // authorisation belongs to the athlete; while another record still
      // holds the same athlete it stays, or that record would lose its grant.
      const athlete = await prisma.user.findUnique({
        where: { id: userId },
        select: { stravaAthleteId: true },
      });
      const sharedWith = athlete?.stravaAthleteId
        ? await otherHoldersOfAccount("strava", athlete.stravaAthleteId, userId)
        : [];
      if (sharedWith.length === 0) {
        try {
          await stravaOAuth.deauthorize(connection.accessToken);
        } catch (err) {
          getEvent()?.addWarning(
            `strava: deauthorize failed on disconnect: ${err}`,
          );
        }
      }
      await prisma.user.update({
        where: { id: userId },
        data: STRAVA_DISCONNECTED,
      });
      return true;
    }
  }
}

/** Disconnect `provider` from the record `userId`. */
export async function disconnectOAuth(
  provider: OAuthKitProvider,
  userId: string,
): Promise<DisconnectOutcome> {
  if (!(await dropGrant(provider, userId))) return "not_connected";
  await auditLog(AUDIT_ACTION[provider], { userId });
  // A provider app the record borrowed from a guardian served this
  // connection only; it leaves with it.
  await releaseSharedClientApp(provider, userId, "disconnected");
  await markDisconnected(userId, provider);
  return "disconnected";
}

/**
 * End the connection before the provider app behind it is deleted. Strava and
 * Withings have to be told, and that takes the stored token, so it cannot be
 * done afterwards. A borrowed app's marker goes as well when nothing was
 * connected; left behind, it would later claim an app of the record's own.
 * Best effort: whatever fails here must not keep the credentials, and the
 * caller clears the grant itself in any case.
 */
export async function disconnectBeforeCredentialDelete(
  provider: OAuthKitProvider,
  userId: string,
): Promise<void> {
  try {
    if ((await disconnectOAuth(provider, userId)) === "not_connected") {
      await releaseSharedClientApp(provider, userId, "disconnected");
    }
  } catch (err) {
    getEvent()?.addWarning(
      `${provider}: disconnect before credential delete failed: ${err}`,
    );
  }
}
