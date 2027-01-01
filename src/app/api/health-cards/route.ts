/**
 * `GET` / `POST /api/health-cards` — SMART Health Cards for Apple Health
 * (#1437).
 *
 * `GET` says whether this instance can issue at all: a card names the
 * instance's public https origin as its issuer, and without one there is
 * nothing a phone could verify against.
 *
 * `POST` issues one card over the lab results and vaccinations the person
 * picked, signed with the instance's ES256 key
 * (`src/lib/health-cards/signing-key.ts`). Nothing is stored: the card goes
 * back in the response as its JWS and its `shc:/` QR strings, and the page
 * saves the JWS as a `.smart-health-card` file.
 *
 * Owner only. The caller is resolved with `requireSelfAuth()`, so a delegate
 * and a managed profile's guardian are refused: a card asserts a person's
 * name and birth date under the issuer's signature, and minting one is the
 * person's own act. A share link cannot reach this route at all, because it
 * authenticates by the token in its own path and resolves nothing here.
 * Rate limited per account, audited as `sharing.health_card.issued` with the
 * counts and the key id, never the card.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireSelfAuth } from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { healthCardIssueSchema } from "@/lib/validations/health-cards";
import { resolveHealthCardIssuer } from "@/lib/health-cards/issuer";
import { issueHealthCard } from "@/lib/health-cards/issue";

export const dynamic = "force-dynamic";

export const HEALTH_CARD_ISSUE_LIMIT = 20;
export const HEALTH_CARD_ISSUE_WINDOW_MS = 60 * 60 * 1000;

export const GET = apiHandler(async () => {
  await requireSelfAuth();
  annotate({ action: { name: "health-card.status" } });
  const issuer = resolveHealthCardIssuer();
  return apiSuccess({
    issuer: issuer.ok ? issuer.iss : null,
    refusal: issuer.ok ? null : issuer.reason,
  });
});

export const POST = apiHandler(async (request: NextRequest) => {
  const { user } = await requireSelfAuth();
  annotate({ action: { name: "health-card.issue" } });

  const issuer = resolveHealthCardIssuer();
  if (!issuer.ok) {
    return apiError("This server has no public https address to sign as", 409, {
      errorCode: "health-card.issuer-unavailable",
    });
  }

  const rl = await checkRateLimit(
    `health-card:${user.id}`,
    HEALTH_CARD_ISSUE_LIMIT,
    HEALTH_CARD_ISSUE_WINDOW_MS,
  );
  if (!rl.allowed) {
    return apiError("Too many health cards, try again later", 429, {
      errorCode: "health-card.rate-limited",
    });
  }

  const parsed = await parseJsonBody(request, healthCardIssueSchema, {
    maxBytes: 8 * 1024,
    errorCode: "health-card.invalid",
  });
  if (!parsed.ok) return parsed.error;

  const outcome = await issueHealthCard({
    userId: user.id,
    iss: issuer.iss,
    labResultIds: parsed.data.labResultIds,
    vaccinationIds: parsed.data.vaccinationIds,
  });
  if (!outcome.ok) {
    if (outcome.reason === "item_not_found") {
      return apiError("A selected item was not found", 404, {
        errorCode: "health-card.item-not-found",
      });
    }
    if (outcome.reason === "name_missing") {
      return apiError("A health card needs the name on your profile", 409, {
        errorCode: "health-card.name-missing",
      });
    }
    if (outcome.reason === "vaccine_uncoded") {
      return apiError("A health card has no code for a selected vaccine", 422, {
        errorCode: "health-card.vaccine-uncoded",
      });
    }
    return apiError("A selected lab result has no value", 422, {
      errorCode: "health-card.empty-result",
    });
  }

  annotate({
    meta: {
      health_card_labs: outcome.labCount,
      health_card_vaccinations: outcome.vaccinationCount,
      health_card_qr_chunks: outcome.qr.length,
    },
  });
  await auditLog("sharing.health_card.issued", {
    userId: user.id,
    details: {
      labResults: outcome.labCount,
      vaccinations: outcome.vaccinationCount,
      kid: outcome.kid,
    },
  });

  return apiSuccess(
    { jws: outcome.jws, qr: outcome.qr, issuer: issuer.iss },
    201,
  );
});
