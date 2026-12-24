/**
 * `/api/emergency-card/wallet/apple` — the record's emergency card in Apple
 * Wallet (v1.50).
 *
 *   GET    → the status, `{ apple }`: the same resolution as
 *            `emergencyCard.wallet.apple` on `/api/auth/me`. Cookie or a
 *            full-access token (the app).
 *   POST   → make the pass: its own `hlm_` link (the raw token sealed under
 *            the instance key, because every update draws the QR code again),
 *            the ticked items and the expiry frozen on it, and the pass row.
 *            Returns where to download it; never the token, never the URL.
 *            An expired pass is replaced: withdrawn in the same transaction,
 *            so its devices fetch the withdrawn version. A live one is 409.
 *            Cookie only, with a fresh proof of the person at the keyboard.
 *   PATCH  → whether the live pass carries its QR code (v1.51). The pass is
 *            rebuilt at once and its devices are pushed, so the pass in
 *            Wallet follows without being added again. Cookie only.
 *   DELETE → withdraw it: the link stops answering, the pass is stamped and
 *            from then on downloads in its withdrawn version. Cookie only.
 *
 * Auth: `requireGuardianAuth()`, the owner on their own record or the
 * guardian of a managed profile; a delegate on an adult's record is refused.
 * The printed card's link and this pass's link are separate: withdrawing one
 * leaves the other.
 */
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";

import {
  apiHandler,
  assertRecentCookieProof,
  requireGuardianAuth,
} from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { isApiGloballyEnabled } from "@/lib/app-settings";
import { auditLog } from "@/lib/auth/audit";
import { EMERGENCY_WALLET_ASK_KEY } from "@/lib/daily/ask-intents";
import { prisma } from "@/lib/db";
import {
  emergencyWalletAppleCreateSchema,
  emergencyWalletAppleUpdateSchema,
  normaliseFields,
} from "@/lib/emergency-card/fields";
import { cardCookieOnlyRefusal } from "@/lib/emergency-card/manage";
import { mintCardToken } from "@/lib/emergency-card/token";
import {
  resolveEmergencyWalletApple,
  walletSignerReadiness,
  walletUnavailableReason,
} from "@/lib/emergency-card/wallet-pass/availability";
import {
  buildWalletPassFiles,
  hasLiveWalletPass,
  latestWalletPass,
  refreshWalletPass,
  signerIdentityFor,
  toWalletPassSummary,
  voidWalletPass,
  WALLET_MINT_LIMIT_PER_HOUR,
  WALLET_WINDOW_MS,
} from "@/lib/emergency-card/wallet-pass/service";
import { WALLET_DOWNLOAD_PATH } from "@/lib/emergency-card/wallet-pass/constants";
import {
  enqueueWalletPassRefresh,
  enqueueWalletReadyPush,
  enqueueWalletVoidPush,
} from "@/lib/emergency-card/wallet-pass/queues";
import {
  livePassWhere,
  voidExpiredWalletPasses,
} from "@/lib/emergency-card/wallet-pass/void";
import { createWalletPass } from "@/lib/emergency-card/wallet-pass/store";
import { hasPublicHttpsAppUrl, resolveOrigin } from "@/lib/http/origin";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { withIdempotency } from "@/lib/idempotency";
import { annotate } from "@/lib/logging/context";
import { isP2002 } from "@/lib/prisma-errors";
import { WALLET_RELAY_CONSENT_TEXT_VERSION } from "@/lib/push-relay/config";
import { checkRateLimit } from "@/lib/rate-limit";
import { destroyedDetails } from "@/lib/sharing/audit-details";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

function walletExists(): Response {
  return apiError(
    "This card already has a Wallet pass. Withdraw it for a new one.",
    409,
    { errorCode: "emergency-card.wallet.exists" },
  );
}

function noWalletPass(): Response {
  return apiError("This card has no Wallet pass", 404, {
    errorCode: "emergency-card.wallet.none",
  });
}

export const GET = apiHandler(async (request: NextRequest) => {
  const auth = await requireGuardianAuth();
  annotate({ action: { name: "emergency-card.wallet.status" } });
  const apple = await resolveEmergencyWalletApple({
    recordUserId: auth.user.id,
    allowed: true,
    origin: resolveOrigin(request),
    authMethod: auth.authMethod,
    callerIsAdmin: auth.actor.role === "ADMIN",
    relayHintDismissed: auth.actor.walletRelayHintDismissed,
  });
  return apiSuccess({ apple });
});

// Wrapped in place, so the export carries its own fresh-proof gate.
export const POST = apiHandler(
  withIdempotency(async (request: NextRequest): Promise<Response> => {
    const auth = await requireGuardianAuth();
    if (auth.authMethod !== "cookie") return cardCookieOnlyRefusal();
    const { user, actor } = auth;
    // The proof is the person at the keyboard, so it is the actor's session.
    await assertRecentCookieProof(actor, auth.session.id);
    annotate({ action: { name: "emergency-card.wallet.create" } });

    if (!(await isApiGloballyEnabled())) {
      return apiError("API is globally disabled", 403, {
        errorCode: "emergency-card.api_disabled",
      });
    }

    const rl = await checkRateLimit(
      `emergency-card:wallet-mint:${actor.id}`,
      WALLET_MINT_LIMIT_PER_HOUR,
      WALLET_WINDOW_MS,
    );
    if (!rl.allowed) {
      return apiError("Too many Wallet passes, try again later", 429, {
        errorCode: "emergency-card.rateLimited",
      });
    }

    const origin = resolveOrigin(request);
    const readiness = await walletSignerReadiness();
    const unavailable = walletUnavailableReason(readiness, origin);
    if (
      unavailable ||
      !readiness.signer ||
      !readiness.passTypeIdentifier ||
      !readiness.teamIdentifier
    ) {
      return apiError("Apple Wallet is not available on this server", 409, {
        errorCode: "emergency-card.wallet.unavailable",
        reason: unavailable ?? "relay_not_ready",
      });
    }

    const parsed = await parseJsonBody(
      request,
      emergencyWalletAppleCreateSchema,
      { maxBytes: 4 * 1024 },
    );
    if (!parsed.ok) return parsed.error;
    if (
      readiness.signer === "RELAY" &&
      parsed.data.consentTextVersion !== WALLET_RELAY_CONSENT_TEXT_VERSION
    ) {
      return apiError("Accept the current Wallet signing notice", 422, {
        errorCode: "emergency-card.wallet.consent",
      });
    }

    const now = new Date();
    if (await hasLiveWalletPass(user.id, now)) return walletExists();

    const fields = normaliseFields(parsed.data.fields);
    const expiresAt =
      typeof parsed.data.expiresInDays === "number"
        ? new Date(now.getTime() + parsed.data.expiresInDays * DAY_MS)
        : null;
    const qrCode = parsed.data.qrCode ?? hasPublicHttpsAppUrl();
    const minted = mintCardToken();
    const serialNumber = randomUUID();
    const { contentHash } = await buildWalletPassFiles({
      userId: user.id,
      fields,
      // The one request-locale rule: the reader's language cookie, then the
      // stored choice, then the operator's default.
      locale: await resolveServerLocale({ request, userLocale: actor.locale }),
      timezone: user.timezone || DEFAULT_TIMEZONE,
      signer: signerIdentityFor(readiness.signer, readiness.passTypeIdentifier),
      passTypeIdentifier: readiness.passTypeIdentifier,
      teamIdentifier: readiness.teamIdentifier,
      serialNumber,
      rawLinkToken: minted.raw,
      origin,
      qrCode,
      contentChangedAt: now,
      expiresAt,
      voidedAt: null,
      now,
    });

    let created;
    let replaced = 0;
    try {
      created = await prisma.$transaction(async (tx) => {
        replaced = await voidExpiredWalletPasses(tx, user.id, now);
        // The start page's Wallet offer is done once a pass is made: the
        // same ledger row its "Later" writes, so it never comes back.
        await tx.dismissedPriorityItem.upsert({
          where: {
            userId_itemKey: {
              userId: user.id,
              itemKey: EMERGENCY_WALLET_ASK_KEY,
            },
          },
          update: {},
          create: { userId: user.id, itemKey: EMERGENCY_WALLET_ASK_KEY },
        });
        return createWalletPass(tx, {
          userId: user.id,
          createdById: actor.id,
          token: minted,
          serialNumber,
          fields,
          expiresAt,
          signer: readiness.signer!,
          passTypeIdentifier: readiness.passTypeIdentifier!,
          teamIdentifier: readiness.teamIdentifier!,
          webServiceOrigin: origin,
          contentHash,
          contentChangedAt: now,
          consentTextVersion:
            readiness.signer === "RELAY"
              ? WALLET_RELAY_CONSENT_TEXT_VERSION
              : "local",
          qrCode,
        });
      });
    } catch (err) {
      // A second mint racing this one lost to the one-live-link index.
      if (isP2002(err)) return walletExists();
      throw err;
    }

    await auditLog("emergency-card.wallet.create", {
      userId: user.id,
      details: {
        linkId: created.linkId,
        serialNumber,
        fields,
        expiresAt: expiresAt?.toISOString() ?? null,
        signer: readiness.signer,
        qrCode,
      },
    });

    // The expired pass this one replaced reaches its devices withdrawn.
    if (replaced > 0) await enqueueWalletVoidPush();
    // "Ready for Wallet" on the iPhone, unless a device has it by then.
    await enqueueWalletReadyPush(user.id);
    const pass = await latestWalletPass(user.id);
    if (!pass) throw new Error("the new wallet pass is not there");
    return apiSuccess(
      {
        pass: toWalletPassSummary(pass, now),
        downloadPath: WALLET_DOWNLOAD_PATH,
      },
      201,
    );
  }),
);

export const PATCH = apiHandler(async (request: NextRequest) => {
  const auth = await requireGuardianAuth();
  if (auth.authMethod !== "cookie") return cardCookieOnlyRefusal();
  const { user, actor } = auth;
  annotate({ action: { name: "emergency-card.wallet.update" } });

  const rl = await checkRateLimit(
    `emergency-card:wallet-update:${actor.id}`,
    WALLET_MINT_LIMIT_PER_HOUR,
    WALLET_WINDOW_MS,
  );
  if (!rl.allowed) {
    return apiError("Too many Wallet pass changes, try again later", 429, {
      errorCode: "emergency-card.rateLimited",
    });
  }

  const parsed = await parseJsonBody(
    request,
    emergencyWalletAppleUpdateSchema,
    { maxBytes: 1024 },
  );
  if (!parsed.ok) return parsed.error;
  const { qrCode } = parsed.data;

  const now = new Date();
  const live = await prisma.walletPass.findFirst({
    where: { userId: user.id, ...livePassWhere(now) },
    orderBy: { createdAt: "desc" },
    select: { id: true, serialNumber: true, qrCode: true },
  });
  if (!live) return noWalletPass();

  if (live.qrCode !== qrCode) {
    await prisma.walletPass.update({
      where: { id: live.id },
      data: { qrCode },
    });
    // The new content now, so a download right after is the new pass and
    // the web service lists it as changed; the refresh job pushes the
    // devices, throttled like every other change.
    await refreshWalletPass(live.id, now);
    await enqueueWalletPassRefresh(live.id, 1);
    await auditLog("emergency-card.wallet.update", {
      userId: user.id,
      details: { serialNumber: live.serialNumber, qrCode },
    });
  }
  annotate({ meta: { wallet_qr_code: qrCode } });

  const pass = await latestWalletPass(user.id);
  if (!pass) throw new Error("the wallet pass is not there");
  return apiSuccess({ pass: toWalletPassSummary(pass, now) });
});

export const DELETE = apiHandler(async () => {
  const auth = await requireGuardianAuth();
  if (auth.authMethod !== "cookie") return cardCookieOnlyRefusal();
  const { user } = auth;
  annotate({ action: { name: "emergency-card.wallet.revoke" } });

  const voided = await voidWalletPass(user.id, "OWNER");
  if (!voided) return noWalletPass();
  await auditLog("emergency-card.wallet.revoke", {
    userId: user.id,
    details: {
      linkId: voided.linkId,
      serialNumber: voided.serialNumber,
      ...destroyedDetails({
        model: "WalletPass",
        id: voided.walletPassId,
        label: voided.serialNumber.slice(0, 8),
        effectiveAt: voided.createdAt,
      }),
    },
  });
  return apiSuccess({ revoked: true });
});
