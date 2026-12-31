import { NextRequest } from "next/server";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { prisma } from "@/lib/db";
import { apiSuccess, apiError, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { isPublicUrl } from "@/lib/validations/notifications";
import { isLocalAiHostAllowed } from "@/lib/ai/local-host-allowlist";
import { encrypt, decrypt } from "@/lib/crypto";
import { resolveProviderAvailability } from "@/lib/ai/provider";
import { readServerProviderHealth } from "@/lib/ai/server-provider-health";
import { hasActiveConsentForSurface } from "@/lib/ai/consent-guard";
import { getAssistantFlags } from "@/lib/feature-flags";
import {
  providerCredentialPolicy,
  providerWorkAuthorityForRecord,
} from "@/lib/sharing/provider-work-authority";
import { annotate } from "@/lib/logging/context";
import type { z } from "zod/v4";
import { aiProviderPatchSchema } from "@/lib/validations/ai-provider";
import {
  chainWithReasoningEffort,
  parseProviderChain,
  serializeProviderChain,
} from "@/lib/ai/provider-chain";
import { reasoningEffortFor } from "@/lib/ai/reasoning-effort";
import { forgetProviderHealth } from "@/lib/ai/provider-health-ledger";
import { forgetLastWorkingProvider } from "@/lib/ai/provider-runner";
import type { ProviderChainType } from "@/lib/ai/provider-chain";
import { clearStatusNegativeWindows } from "@/lib/insights/status-negative-window";
import {
  coachBudgetsAfterWrite,
  parseCoachBudgets,
} from "@/lib/ai/coach/coach-budgets";
import { Prisma } from "@/generated/prisma/client";
import { withUserRowLock } from "@/lib/user-row-lock";
import { isDemoMode } from "@/lib/demo-mode";

/** The client a settings read or write goes through: the row lock's. */
type Db = Pick<Prisma.TransactionClient, "user">;

export const dynamic = "force-dynamic";

/** The chain entries this route configures (Codex signs in elsewhere). */
const USER_SETTINGS_PROVIDERS: readonly ProviderChainType[] = [
  "openai",
  "anthropic",
  "local",
  "openai-compatible",
];

/**
 * #1279 — after the changed provider settings are written, start background
 * work afresh: it skips a provider the health ledger benched, and a status
 * note waits out its negative window, so without this a fixed setup would sit
 * out a pause the old one earned. The last-working memo goes too: it would
 * otherwise lead with the provider that answered before for up to an hour.
 */
async function startProviderWorkAfresh(userId: string): Promise<void> {
  forgetLastWorkingProvider(userId);
  await Promise.all([
    ...USER_SETTINGS_PROVIDERS.map((providerType) =>
      forgetProviderHealth({ userId, providerType }),
    ),
    clearStatusNegativeWindows(userId),
  ]);
}

/** Whether a stored or requested provider value is the Local provider. */
function isLocal(provider: string | null | undefined): boolean {
  return (provider ?? "").toUpperCase() === "LOCAL";
}

/**
 * #1417 — the column `model` writes: the model of the provider this request
 * saves, which is Local's own column when that is Local and the shared one
 * otherwise. The provider is the one in the body, or the saved one when the
 * body names none.
 */
async function modelColumn(
  db: Db,
  userId: string,
  requested: string | null | undefined,
): Promise<"aiLocalModel" | "aiModel"> {
  const provider =
    requested !== undefined
      ? requested
      : (
          await db.user.findUnique({
            where: { id: userId },
            select: { aiProvider: true },
          })
        )?.aiProvider;
  return isLocal(provider) ? "aiLocalModel" : "aiModel";
}

export const GET = apiHandler(async () => {
  const { user } = await requireAuth();
  annotate({ action: { name: "user.ai-provider.get" } });

  const u = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      aiProvider: true,
      aiModel: true,
      aiLocalBaseUrl: true,
      aiLocalModel: true,
      aiAnthropicKeyEncrypted: true,
      aiLocalKeyEncrypted: true,
      aiOpenaiKeyEncrypted: true,
      // v1.33.1 (#470) — the OpenAI-compatible gateway.
      aiCompatBaseUrl: true,
      aiCompatKeyEncrypted: true,
      aiCompatModel: true,
      // v1.22 (#89)
      aiResponseTimeoutSeconds: true,
      // #1126 — the reasoning settings live on the chain entries.
      aiProviderChain: true,
      aiCoachBudgets: true,
      // v1.38.19 — a managed profile is never the party that gives
      // consent for itself; the offer below has to know.
      managedProfileAt: true,
    },
  });

  // Effective availability: surfaces whether ANY provider can serve this
  // user — including the operator's admin-managed key when the user has set
  // no personal provider. iOS keys its Coach visibility off `aiAvailable` so
  // a server-managed provider is no longer invisible to the client.
  // `managedBy` reports the origin only; no admin keys/endpoints are leaked.
  //
  // The operator's master switch is part of the answer: with every AI
  // capability switched off there is no AI available, whatever is
  // configured, so a native client that keys on this field hides its AI
  // surfaces. The switches fail closed (a read error reads as all off).
  const [presence, assistantFlags] = await Promise.all([
    resolveProviderAvailability(user.id),
    getAssistantFlags(),
  ]);
  const aiAvailable = presence.aiAvailable && assistantFlags.enabled;
  const { managedBy } = presence;

  // ── v1.38.19 — the shared provider, honestly ────────────────
  // `managedBy: "server"` says the operator configured a key. It has never
  // said the key WORKS, and the setup flow spent three releases promising
  // that it did. It also says nothing about the consent receipt
  // `consent-guard.ts` demands before any PHI reaches `admin-openai` /
  // `admin-codex`, which is the decision a fresh account is actually
  // missing — the provider was already chosen for them by the default chain.
  //
  // So three additive fields, and every one of them can only ever take the
  // offer away:
  //   serverProviderHealth  — the instance-wide tri-state, fail closed.
  //   serverProviderConsent — this user already holds a receipt.
  //   serverProviderOffer   — all five preconditions hold at once.
  //
  // Nothing here probes a provider. The flow's rule ("nothing in the flow
  // talks to an AI provider") holds: a probe would bill the OPERATOR for
  // every registration on the instance.
  const serverProviderHealth = await readServerProviderHealth();
  const serverProviderConsent = await hasActiveConsentForSurface(
    user.id,
    "coach",
  );
  // `personal`, not merely "not deny": a guardian's own record resolves to
  // `personal`, while a managed profile resolves to `operator-default` —
  // its provider is the operator's by definition, and a child's record does
  // not consent to its own PHI egress. Both must be excluded here, and only
  // the positive form excludes both.
  const credentialPolicy = providerCredentialPolicy(
    providerWorkAuthorityForRecord(user.id),
    u?.managedProfileAt ?? null,
  );
  // A demo instance can show the offer but cannot honour it: the one tap
  // posts `POST /api/consent/ai/web`, which the demo's edge allowlist
  // refuses — and should, since the demo is one shared account and a receipt
  // one visitor minted would turn the operator's provider on for every later
  // one. A button that can only 403 into a generic toast is precisely the
  // misleading failure this surface exists to remove, so there is no button.
  //
  // The offer is worth making while any capability it would unlock is
  // switched on by the operator: the Coach, the briefing, or reading
  // documents. With all three off there is nothing for the consent to open.
  const demoInstance = isDemoMode();
  const offerUnlocksSomething =
    assistantFlags.coach ||
    assistantFlags.briefing ||
    assistantFlags.documentAi;
  const serverProviderOffer =
    !demoInstance &&
    managedBy === "server" &&
    serverProviderHealth === "healthy" &&
    offerUnlocksSomething &&
    credentialPolicy === "personal" &&
    !serverProviderConsent;

  return apiSuccess({
    provider: u?.aiProvider ?? null,
    // The selected provider's model: Local's own column when Local is
    // selected, the shared one otherwise (#1417).
    model: (isLocal(u?.aiProvider) ? u?.aiLocalModel : u?.aiModel) ?? null,
    // The Local provider's base URL and model, whichever provider is
    // selected, so the Local card always shows what is saved for it.
    baseUrl: u?.aiLocalBaseUrl ?? null,
    localModel: u?.aiLocalModel ?? null,
    aiAvailable,
    managedBy,
    hasAnthropicKey: Boolean(u?.aiAnthropicKeyEncrypted),
    anthropicKeyPreview: u?.aiAnthropicKeyEncrypted
      ? `...${decrypt(u.aiAnthropicKeyEncrypted).slice(-4)}`
      : null,
    hasLocalKey: Boolean(u?.aiLocalKeyEncrypted),
    hasOpenaiKey: Boolean(u?.aiOpenaiKeyEncrypted),
    openaiKeyPreview: u?.aiOpenaiKeyEncrypted
      ? `...${decrypt(u.aiOpenaiKeyEncrypted).slice(-4)}`
      : null,
    // v1.33.1 (#470) — the gateway's own configuration. The key is reported
    // as presence only, like every other credential on this surface.
    compatBaseUrl: u?.aiCompatBaseUrl ?? null,
    compatModel: u?.aiCompatModel ?? null,
    hasCompatKey: Boolean(u?.aiCompatKeyEncrypted),
    // v1.22 (#89) — per-user response timeout, in seconds (null = default).
    responseTimeoutSeconds: u?.aiResponseTimeoutSeconds ?? null,
    // #1126 — the Local and gateway entries' reasoning settings (null =
    // Default), read from the chain where they are stored.
    localReasoningEffort: reasoningEffortFor(u?.aiProviderChain, "local"),
    compatReasoningEffort: reasoningEffortFor(
      u?.aiProviderChain,
      "openai-compatible",
    ),
    // The Coach budget of each self-hosted provider, clamped as a turn
    // reads it; a field it does not carry runs on the built-in value.
    localCoachBudget: parseCoachBudgets(u?.aiCoachBudgets).local ?? null,
    compatCoachBudget:
      parseCoachBudgets(u?.aiCoachBudgets)["openai-compatible"] ?? null,
    // v1.38.19 — see the block above. A tri-state and two booleans;
    // no count, no timestamp and no other account is inferable from them.
    serverProviderHealth,
    serverProviderOffer,
    serverProviderConsent,
  });
});

/**
 * #1126 — the chain to write after the Local or gateway form set its entry's
 * reasoning effort, or undefined when nothing changed. Stored on the entry in
 * `aiProviderChain` rather than in a column of their own, so the setting is
 * per entry and a chain can mix a thinking model with one that does not know
 * the field. See `chainWithReasoningEffort` for how a default chain, or a
 * provider absent from the chain, holds the value.
 */
async function chainAfterReasoningSave(
  db: Db,
  userId: string,
  body: Pick<
    z.infer<typeof aiProviderPatchSchema>,
    "localReasoningEffort" | "compatReasoningEffort"
  >,
  pickedNow: unknown,
): Promise<unknown> {
  const current = await db.user.findUnique({
    where: { id: userId },
    select: { aiProviderChain: true, aiProvider: true },
  });
  let chain: unknown = current?.aiProviderChain ?? null;
  if (body.localReasoningEffort !== undefined) {
    chain = chainWithReasoningEffort(chain, "local", body.localReasoningEffort);
  }
  if (body.compatReasoningEffort !== undefined) {
    // Saving the gateway form picks the gateway, so its entry is on: a
    // disabled one read as the person switching off what they had just picked.
    const picked = pickedNow !== undefined ? pickedNow : current?.aiProvider;
    chain = chainWithReasoningEffort(
      chain,
      "openai-compatible",
      body.compatReasoningEffort,
      String(picked ?? "").toUpperCase() === "OPENAI_COMPATIBLE",
    );
  }
  // Written only when it changed: restating Default on a chain that was
  // never customised must not freeze today's default chain into the row.
  const before = serializeProviderChain(
    parseProviderChain(current?.aiProviderChain ?? null),
  );
  return serializeProviderChain(parseProviderChain(chain)) !== before
    ? chain
    : undefined;
}

/** The four stored provider keys: the slot the audit names, the body
 *  field, and the column. */
function keySlotsOf(body: z.infer<typeof aiProviderPatchSchema>) {
  return [
    ["anthropic", body.anthropicKey, "aiAnthropicKeyEncrypted"],
    ["openai", body.openaiKey, "aiOpenaiKeyEncrypted"],
    ["local", body.localKey, "aiLocalKeyEncrypted"],
    ["openai-compatible", body.compatKey, "aiCompatKeyEncrypted"],
  ] as const;
}

/**
 * The Coach budgets column after the body's budget fields, or undefined when
 * the body carries none. Local and the gateway share one column; each write
 * merges into what is stored, and an empty result clears it.
 */
async function coachBudgetsAfterPatch(
  db: Db,
  userId: string,
  body: Pick<
    z.infer<typeof aiProviderPatchSchema>,
    "localCoachBudget" | "compatCoachBudget"
  >,
): Promise<unknown> {
  if (
    body.localCoachBudget === undefined &&
    body.compatCoachBudget === undefined
  ) {
    return undefined;
  }
  const stored = await db.user.findUnique({
    where: { id: userId },
    select: { aiCoachBudgets: true },
  });
  let next: unknown = stored?.aiCoachBudgets ?? null;
  if (body.localCoachBudget !== undefined) {
    next = coachBudgetsAfterWrite(next, "local", body.localCoachBudget);
  }
  if (body.compatCoachBudget !== undefined) {
    next = coachBudgetsAfterWrite(
      next,
      "openai-compatible",
      body.compatCoachBudget,
    );
  }
  return next === null ? Prisma.DbNull : next;
}

/** A key slot value that removes the stored key. */
function isKeyRemoval(value: string | null | undefined): boolean {
  return value === null || value === "";
}

/**
 * Merge the read-dependent fields into `updates` and write them.
 *
 * The model column, the Coach budgets and the reasoning settings are read
 * from the row and merged before the write, and the budgets and the reasoning
 * settings are documents another field of which a second save may be writing
 * at the same moment (the Local form and the gateway form, or the chain
 * editor). The reads and the write run under the account's row lock, so each
 * save reads what the one before it committed. Returns null when the body
 * carried nothing to save, otherwise the stored keys a removal names (read
 * before the write, for the audit) and whether a write happened.
 */
async function saveUnderRowLock(
  userId: string,
  body: z.infer<typeof aiProviderPatchSchema>,
  updates: Record<string, unknown>,
) {
  const reasoningTouched =
    body.localReasoningEffort !== undefined ||
    body.compatReasoningEffort !== undefined;
  return withUserRowLock(userId, async (tx) => {
    if (body.model !== undefined) {
      updates[await modelColumn(tx, userId, body.provider)] =
        body.model === null ? null : body.model.trim() || null;
    }

    const coachBudgets = await coachBudgetsAfterPatch(tx, userId, body);
    if (coachBudgets !== undefined) updates.aiCoachBudgets = coachBudgets;

    if (reasoningTouched) {
      const chain = await chainAfterReasoningSave(
        tx,
        userId,
        body,
        updates.aiProvider,
      );
      if (chain !== undefined) updates.aiProviderChain = chain;
    }

    if (Object.keys(updates).length === 0 && !reasoningTouched) return null;

    // #1417 — Local's base URL and model are NOT cleared when another
    // provider is selected. They used to be, because the URL column read as
    // shared; that wiped a working Local setup whenever the gateway was saved,
    // and a Local entry in a chain lost its address with it. A cloud key
    // cannot reach the address: only the Local resolution reads
    // `aiLocalBaseUrl` (`src/lib/ai/provider.ts`, frozen by
    // `local-endpoint-isolation.test.ts`).

    // A stored provider key is a credential: setting or removing one is
    // audited like every other credential change, with the slot it went into
    // and never the value. A removal used to leave no trace at all. Clearing a
    // slot that held no key removes nothing and is not audited, so the slots a
    // removal names are read before the write.
    const storedKeys = keySlotsOf(body).some(([, value]) => isKeyRemoval(value))
      ? await tx.user.findUnique({
          where: { id: userId },
          select: {
            aiAnthropicKeyEncrypted: true,
            aiOpenaiKeyEncrypted: true,
            aiLocalKeyEncrypted: true,
            aiCompatKeyEncrypted: true,
          },
        })
      : null;

    const wrote = Object.keys(updates).length > 0;
    if (wrote) {
      await tx.user.update({ where: { id: userId }, data: updates });
    }
    return { storedKeys, wrote };
  });
}

export const PATCH = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "user.ai-provider.update" } });

  // Every accepted field states its type in the schema, so a wrongly-typed
  // value is a named issue rather than a key quietly dropped on the floor.
  // The multi-issue envelope is safe to return even though this body carries
  // plaintext credentials: Zod's type and range messages name the received
  // TYPE, never the received value. See the note in the validations module
  // before adding a `.refine()` here.
  const parsed = await parseJsonBody(request, aiProviderPatchSchema, {
    maxBytes: 64 * 1024,
    errorCode: "ai_provider.invalid",
    onInvalid: (error) => {
      annotate({
        action: { name: "user.ai-provider.update" },
        meta: {
          outcome: "validation_failed",
          issue_count: error.issues.length,
        },
      });
    },
  });
  if (!parsed.ok) return parsed.error;
  const body = parsed.data;

  // v1.39.3 — whose configuration this is. Settings saved on an admin account
  // are the operator's own and are still covered by the deprecated
  // `ALLOW_LOCAL_AI_PRIVATE_HOSTS=true`; any other account needs an exact
  // origin in `AI_PRIVATE_ORIGINS`. Read from the saved row, the same rule
  // the provider resolution applies when it later dials the URL.
  const needsHostPolicy =
    (typeof body.baseUrl === "string" && body.baseUrl !== "") ||
    (typeof body.compatBaseUrl === "string" && body.compatBaseUrl !== "");
  const owner = needsHostPolicy
    ? {
        operatorTrusted:
          (
            await prisma.user.findUnique({
              where: { id: user.id },
              select: { role: true },
            })
          )?.role === "ADMIN",
      }
    : {};

  const updates: Record<string, unknown> = {};

  if (body.provider !== undefined) {
    updates.aiProvider =
      body.provider === null || body.provider === "" ? null : body.provider;
  }

  if (body.baseUrl !== undefined) {
    if (body.baseUrl === null || body.baseUrl === "") {
      updates.aiLocalBaseUrl = null;
    } else {
      const trimmed = body.baseUrl.trim();
      // SSRF guard: by default reject private/internal hostnames so a
      // compromised user account cannot point the server at the cloud
      // metadata endpoint or internal admin panels. The operator grants a
      // private endpoint by exact origin (`AI_PRIVATE_ORIGINS`, or the legacy
      // host list); the deprecated `ALLOW_LOCAL_AI_PRIVATE_HOSTS=true` covers
      // an admin account's own settings only (`owner` above), and no grant
      // can open metadata or link-local.
      const allowPrivate = isLocalAiHostAllowed(trimmed, owner);
      if (!allowPrivate && !isPublicUrl(trimmed)) {
        return apiError(
          "Base URL points to an internal/private host. The operator must allow its exact origin on this instance via AI_PRIVATE_ORIGINS (e.g. http://ollama.lan:11434) for a self-hosted Ollama / LM Studio.",
          422,
          { errorCode: "ai_provider.private_host" },
        );
      }
      updates.aiLocalBaseUrl = trimmed;
    }
  }

  // ── v1.33.1 (#470) — the OpenAI-compatible gateway's three fields ──
  // Deliberately a separate block from `baseUrl` above: each address belongs
  // to a single provider and to no other, which is what keeps the OpenAI key
  // from ever being sendable to a user-supplied host.
  if (body.compatBaseUrl !== undefined) {
    if (body.compatBaseUrl === null || body.compatBaseUrl === "") {
      updates.aiCompatBaseUrl = null;
    } else {
      const trimmed = body.compatBaseUrl.trim();
      // Same SSRF floor as the Local provider: a public host always, a
      // private one only when the operator allowlisted it. Gateways on a LAN
      // are the normal case for LiteLLM / vLLM, so the escape hatch matters
      // here as much as it does for Ollama.
      if (!isLocalAiHostAllowed(trimmed, owner) && !isPublicUrl(trimmed)) {
        return apiError(
          "Base URL points to an internal/private host. The operator must allow its exact origin on this instance via AI_PRIVATE_ORIGINS (e.g. http://litellm.lan:4000) for a self-hosted gateway.",
          422,
          { errorCode: "ai_provider.private_host" },
        );
      }
      updates.aiCompatBaseUrl = trimmed;
    }
  }

  if (body.compatModel !== undefined) {
    updates.aiCompatModel =
      body.compatModel === null ? null : body.compatModel.trim() || null;
  }

  // Each key slot: `null` / `""` clears it, anything else is encrypted.
  for (const [, value, column] of keySlotsOf(body)) {
    if (value === undefined) continue;
    updates[column] =
      value === null || value === "" ? null : encrypt(value.trim());
  }

  // ── v1.22 (#89) — response timeout (seconds) ──────────────────
  // The 10–600 bounds are the schema's; an out-of-range value never reaches
  // here.
  if (body.responseTimeoutSeconds !== undefined) {
    updates.aiResponseTimeoutSeconds = body.responseTimeoutSeconds;
  }

  const keySlots = keySlotsOf(body);
  const saved = await saveUnderRowLock(user.id, body, updates);
  if (saved === null) {
    return apiError("No valid fields", 422, {
      errorCode: "ai_provider.no_fields",
    });
  }
  const { storedKeys } = saved;
  if (saved.wrote) await startProviderWorkAfresh(user.id);

  for (const [slot, value, column] of keySlots) {
    if (value === undefined) continue;
    if (isKeyRemoval(value) && storedKeys?.[column] == null) continue;
    await auditLog(
      isKeyRemoval(value)
        ? "user.ai-provider.key.remove"
        : "user.ai-provider.key.set",
      {
        userId: user.id,
        ipAddress: getClientIp(request),
        details: { slot },
      },
    );
  }

  return apiSuccess({ updated: true });
});
