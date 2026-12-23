import { NextRequest } from "next/server";
import { apiHandler, requireAuth, HttpError } from "@/lib/api-handler";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  CODEX_DEVICE_COOKIE,
  pollDeviceCode,
  encryptCodexCreds,
} from "@/lib/ai/codex-oauth";
import { expireHostCookie, readHostCookie } from "@/lib/auth/host-cookie";
import { cookies } from "next/headers";
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { auditLog } from "@/lib/auth/audit";
import { getClientIp, apiSuccess, apiError } from "@/lib/api-response";
import { assertStillActing } from "@/lib/sharing/guardian-minted";
import { annotate } from "@/lib/logging/context";
import { INSIGHTS_CACHE_CLEARED } from "@/lib/insights/cached-text-cipher";
import { forgetProviderHealth } from "@/lib/ai/provider-health-ledger";
import { clearStatusNegativeWindows } from "@/lib/insights/status-negative-window";
import {
  codexCredentialKey,
  startCodexSignIn,
} from "@/lib/ai/codex-slug-cache";

/**
 * v1.4.7.1: Device-code flow polling endpoint.
 *
 * The client polls this every `intervalSeconds` (returned from
 * `device-start`). While the user has not approved on chatgpt.com,
 * we return `status: "pending"` and the client retries. Once Hydra
 * issues an authorization code we exchange it server-side, swap the
 * id_token for an OpenAI API key (RFC 8693), and persist both the
 * key and the OAuth refresh token encrypted on the user record.
 *
 * The cookie that holds the `device_auth_id` + `user_code` lives 15
 * minutes — same window Hydra gives the device code. After success
 * we delete the cookie immediately so a refresh of the page does not
 * try to re-poll a stale device id.
 */
export const POST = apiHandler(async (request: NextRequest) => {
  const auth = await requireAuth();
  const { user } = auth;

  const rl = await checkRateLimit(`codex-device-poll:${user.id}`, 60, 60_000);
  if (!rl.allowed) throw new HttpError(429, "Too many requests");

  const cookieStore = await cookies();
  const cookie = readHostCookie(cookieStore, CODEX_DEVICE_COOKIE);
  if (!cookie) {
    return apiError("No device-auth attempt in progress", 400);
  }

  let deviceAuthId: string;
  let userCode: string;
  try {
    const decoded = JSON.parse(decrypt(cookie)) as {
      deviceAuthId: string;
      userCode: string;
    };
    deviceAuthId = decoded.deviceAuthId;
    userCode = decoded.userCode;
  } catch {
    expireHostCookie(cookieStore, CODEX_DEVICE_COOKIE);
    return apiError("Invalid device-auth state. Restart the flow", 400);
  }

  let result;
  try {
    result = await pollDeviceCode({ deviceAuthId, userCode });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown";
    annotate({ meta: { codex_device_poll_error: message } });
    return apiError("Codex device-poll failed. Please restart the flow", 502);
  }

  if (result.status === "pending") {
    annotate({
      action: { name: "codex.device.poll" },
      meta: { pending: true },
    });
    return apiSuccess({ status: "pending" });
  }

  // status === "connected" → persist the full credential blob
  // (access token + chatgpt_account_id + refresh token), encrypted.
  // The account id is mandatory for the `ChatGPT-Account-ID` header
  // on every Codex backend request.
  const enc = encryptCodexCreds(result.creds);
  await assertStillActing(auth);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      codexAccessTokenEncrypted: enc.accessEncrypted,
      codexRefreshTokenEncrypted: enc.refreshEncrypted,
      codexTokenExpiresAt: result.creds.expiresAt,
      codexConnectedAt: new Date(),
      codexConnectionStatus: "connected",
      insightsCachedAt: null,
      ...INSIGHTS_CACHE_CLEARED,
      insightsCachedLocale: null,
    },
  });

  expireHostCookie(cookieStore, CODEX_DEVICE_COOKIE);
  // What this process learned about the old sign-in's models no longer
  // describes a different account (`codex-slug-cache.ts`).
  startCodexSignIn({
    key: codexCredentialKey.user(user.id),
    accountId: result.creds.accountId,
  });
  // A new sign-in: whatever the ledger held against the old one no longer
  // describes this credential, and (#1279) the person's notes stop waiting
  // out windows it earned, as on a save of their provider settings.
  await Promise.all([
    forgetProviderHealth({ userId: user.id, providerType: "codex" }),
    clearStatusNegativeWindows(user.id),
  ]);

  await auditLog("codex.oauth.connected", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: { method: "device_code" },
  });
  annotate({
    action: { name: "codex.device.poll" },
    meta: { connected: true },
  });

  return apiSuccess({ status: "connected" });
});
