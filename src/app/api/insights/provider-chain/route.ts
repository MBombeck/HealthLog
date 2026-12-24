import type { NextRequest } from "next/server";
import { apiHandler, HttpError, requireAuth } from "@/lib/api-handler";
import { apiSuccess } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { annotate } from "@/lib/logging/context";
import { probeProviderChain, resolveProviderChain } from "@/lib/ai/provider";
import {
  forgetLastWorkingProvider,
  getLastWorkingProvider,
  servingOrder,
} from "@/lib/ai/provider-runner";
import { prisma } from "@/lib/db";
import {
  localServesMainChain,
  mainChainServing,
  parseProviderChain,
} from "@/lib/ai/provider-chain";
import { isReasoningProviderType } from "@/lib/ai/reasoning-effort";
import { providerChainPutSchema } from "@/lib/validations/ai-provider";
import { withUserRowLock } from "@/lib/user-row-lock";

/**
 * v1.4.16 — read-only chain summary for the Settings → AI
 * section. Returns:
 *   - `activeProvider`: the provider a chain run would ask first, in the
 *     order the runner walks (`servingOrder`: ledger skips and the
 *     last-working memo included). Null when the user has no providers
 *     configured at all.
 *   - `cachedActiveProvider`: the last working provider from the
 *     in-process cache, when one is set. Surfaces "Active: codex
 *     (cached: openai)" so a user can see the runner has rerouted to
 *     a fallback without digging through logs.
 *   - `configuredChain`: ordered list of `{providerType, enabled,
 *     available}` entries. `available` is the presence probe's own
 *     answer for that entry's credential (`probeProviderChain`), enabled
 *     or not: an entry without a key, address or sign-in is listed but
 *     cannot answer, so a picker must not offer it.
 *
 * v1.4.16 added the matching `PUT` for the new dropdown-driven
 * settings UX — the user reorders/toggles entries in the section and
 * the section persists the chain through this endpoint. The persisted
 * shape lives on `User.aiProviderChain` (Json); a malformed payload
 * from an out-of-date client cannot poison generation because every
 * read goes through `parseProviderChain()`, which falls back to the
 * default chain when given garbage.
 */
export const GET = apiHandler(async () => {
  const { user } = await requireAuth();

  // v1.4.16 (code-review) — the GET response used
  // to surface the resolveProviderChain()-filtered list, which DROPS
  // disabled entries. The Settings UI seeded `enabled: true` for every
  // returned row, so disabling an entry made it disappear from the
  // list and lose its toggle position. Read the *persisted* chain as it
  // serves (`mainChainServing`, the picked gateway placed) so disabled rows
  // still round-trip and the user can re-enable them. The active-provider
  // summary walks the runner's own order (`servingOrder`) so the displayed
  // "active = …" is the provider that answers.
  const userRow = await prisma.user.findUnique({
    where: { id: user.id },
    select: { aiProviderChain: true, aiProvider: true },
  });
  const persisted = mainChainServing({
    aiProvider: userRow?.aiProvider ?? null,
    aiProviderChain: userRow?.aiProviderChain ?? null,
  });

  const [resolved, presence] = await Promise.all([
    resolveProviderChain(user.id, null).then((chain) =>
      servingOrder(user.id, chain),
    ),
    probeProviderChain(user.id),
  ]);
  const availableTypes = new Set(presence.availableTypes ?? []);
  // #1417 — Local's address outlives a move to another provider, but this is
  // the main chain, where Local serves only while it is the picked provider.
  if (!localServesMainChain({ aiProvider: userRow?.aiProvider ?? null })) {
    availableTypes.delete("local");
  }
  const cached = getLastWorkingProvider(user.id);

  annotate({
    action: { name: "insights.provider_chain.get" },
    meta: {
      chain_length: persisted.length,
      chain_enabled_count: persisted.filter((e) => e.enabled).length,
      chain_active: resolved[0]?.providerType ?? null,
      chain_cached_active: cached,
    },
  });

  return apiSuccess({
    activeProvider: resolved[0]?.providerType ?? null,
    cachedActiveProvider: cached,
    configuredChain: persisted.map((entry) => ({
      providerType: entry.providerType,
      enabled: entry.enabled,
      available: availableTypes.has(entry.providerType),
    })),
  });
});

export const PUT = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "insights.provider_chain.update" } });

  const parsed = await parseJsonBody(request, providerChainPutSchema, {
    maxBytes: 64 * 1024,
    message: "Invalid provider chain payload",
  });
  if (!parsed.ok) return parsed.error;

  // Defence-in-depth: reject duplicate provider types so a stale-tab
  // resubmit cannot create a chain that walks the same entry twice.
  // `parseProviderChain()` already deduplicates on read but we'd rather
  // never persist a duplicate to begin with — drift between the two
  // representations is the kind of bug that wastes an evening.
  const seen = new Set<string>();
  for (const entry of parsed.data.chain) {
    if (seen.has(entry.providerType)) {
      throw new HttpError(422, "Duplicate provider in chain");
    }
    seen.add(entry.providerType);
  }

  // Normalise priority to insertion order (1-based). UI hands us the
  // visual order it wants persisted; we make priority match so a later
  // GET reflects the same order without depending on the client's math.
  //
  // #1126 — a reasoning setting the body leaves out is carried over from the
  // stored entry of the same type, so the chain editor (which only reorders
  // and toggles) and an older client cannot wipe it by saving the order.
  // `null` clears it; the schema has already refused it on any type other
  // than `local` / `openai-compatible`.
  //
  // The carry-over reads the stored chain and writes the whole chain back, so
  // the read and the write run under the account's row lock: a reasoning
  // setting the Local or gateway form saves at the same moment is then read
  // here after it committed, instead of being written over by the chain this
  // save read before it.
  const normalised = await withUserRowLock(user.id, async (tx) => {
    const stored = await tx.user.findUnique({
      where: { id: user.id },
      select: { aiProviderChain: true, aiProvider: true },
    });
    const storedChain = parseProviderChain(stored?.aiProviderChain ?? null);
    const storedEffort = new Map(
      storedChain.map((e) => [e.providerType, e.reasoningEffort ?? null]),
    );
    // A disabled gateway entry with an effort is the holder the gateway form
    // writes, which the picked gateway still serves behind
    // (`servesPickedGateway`). Whether it was on is read from the chain as it
    // serves, the one the GET showed, so switching the holder off here is the
    // person's word and its effort goes with the switch.
    const gatewayWasOn =
      mainChainServing({
        aiProvider: stored?.aiProvider ?? null,
        aiProviderChain: stored?.aiProviderChain ?? null,
      }).find((e) => e.providerType === "openai-compatible")?.enabled === true;
    // A picked gateway serves unless the chain switches it off, so a chain
    // that merely leaves it out would bring it back. The GET always lists it,
    // so a body without it is the person removing it: it stays as a row that
    // is switched off, last.
    const sent = parsed.data.chain;
    const gatewayRemoved =
      stored?.aiProvider?.toUpperCase() === "OPENAI_COMPATIBLE" &&
      !seen.has("openai-compatible");
    const wanted: typeof sent = gatewayRemoved
      ? [...sent, { providerType: "openai-compatible", enabled: false }]
      : sent;
    const chain = wanted.map((entry, idx) => {
      const switchedOff =
        entry.providerType === "openai-compatible" &&
        !entry.enabled &&
        (gatewayWasOn || gatewayRemoved);
      const reasoningEffort =
        !isReasoningProviderType(entry.providerType) || switchedOff
          ? null
          : entry.reasoningEffort === undefined
            ? (storedEffort.get(entry.providerType) ?? null)
            : entry.reasoningEffort;
      return {
        providerType: entry.providerType,
        priority: idx + 1,
        enabled: entry.enabled,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      };
    });

    await tx.user.update({
      where: { id: user.id },
      data: { aiProviderChain: chain },
    });
    return chain;
  });
  forgetLastWorkingProvider(user.id);

  annotate({
    meta: {
      chain_length: normalised.length,
      chain_first: normalised[0]?.providerType ?? null,
      chain_disabled_count: normalised.filter((e) => !e.enabled).length,
    },
  });

  return apiSuccess({ saved: true });
});
