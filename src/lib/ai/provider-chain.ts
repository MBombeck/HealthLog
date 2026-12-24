/**
 * v1.4.16 — multi-provider redundancy.
 *
 * The persisted shape on `User.aiProviderChain` is a JSON array of
 * entries describing **which** providers to try and **in what order**.
 * Credentials live in the dedicated encrypted columns
 * (`codex*Encrypted`, `aiOpenaiKeyEncrypted`, `aiAnthropicKeyEncrypted`,
 * `aiLocalKeyEncrypted`); the chain is pure metadata so AES-256-GCM key
 * rotation via `scripts/rotate-encryption-key.ts` keeps working
 * unchanged.
 *
 * Why a separate module rather than inlining the parser into
 * `provider.ts`: the chain feeds three call sites (the runner, the
 * Settings UI summary endpoint, and the integration test fixture),
 * and a defensive parser-with-default keeps each call site short. A
 * malformed chain on disk (manual SQL edit, half-applied migration)
 * MUST never break insight generation — it falls back to the
 * `PROVIDER_CHAIN_DEFAULT`.
 */

import {
  isReasoningEffort,
  isReasoningProviderType,
  type ReasoningEffort,
  type ReasoningProviderType,
} from "./reasoning-effort";

/**
 * Provider tags used in the chain. `admin-openai` is the legacy
 * `AppSettings.adminAiKeyEncrypted` fallback (so misconfigured users
 * still see insights via the operator's key); `admin-codex` is the
 * operator-shared central Codex (ChatGPT-subscription) connection a user
 * opts into via `useCentralCodex`; the rest map 1:1 onto the per-user
 * encrypted-credential columns.
 *
 * `admin-codex` is NOT part of `PROVIDER_CHAIN_DEFAULT` and is never
 * offered in the chain editor — it is appended to a user's resolved chain
 * at resolution time ONLY when they opted in AND the operator connected it
 * (see `resolveProviderChain`), so a persisted `admin-codex` entry never
 * resolves on its own.
 *
 * `openai-compatible` (v1.33.1, #470) is the user-configured gateway —
 * LiteLLM, OpenRouter, vLLM, or any other endpoint on the
 * `/v1/chat/completions` wire. It is offered in the chain editor but is NOT
 * part of `PROVIDER_CHAIN_DEFAULT`: it resolves only against the base URL the
 * user saved, so putting it in the default chain would put an entry there
 * that can never resolve for anyone who has not configured it. It reads its
 * own three columns and never the OpenAI ones — the OpenAI arm's pinned base
 * URL stays pinned.
 *
 * Distinct from `ProviderType` (in `types.ts`) because that enum tags
 * the **runtime** provider instance — which has no notion of "admin
 * OpenAI" vs "user OpenAI" at the wire level (both are
 * `OpenAIClient`). The chain operates at the **resolution** layer
 * where that distinction matters.
 */
export const PROVIDER_CHAIN_TYPES = [
  "codex",
  "openai",
  "anthropic",
  "local",
  "openai-compatible",
  "admin-openai",
  "admin-codex",
] as const;

export type ProviderChainType = (typeof PROVIDER_CHAIN_TYPES)[number];

export interface ProviderChainEntry {
  providerType: ProviderChainType;
  priority: number;
  enabled: boolean;
  /** Only ever set on a `REASONING_PROVIDER_TYPES` entry. Absent = Default. */
  reasoningEffort?: ReasoningEffort;
}

/**
 * Default chain when the user has not customised one. Order reflects
 * the cheapest-first preference users have voiced in v1.4.x feedback:
 *   1. codex — covered by ChatGPT Pro/Plus subscription (no per-token
 *      cost on top of what the user already pays).
 *   2. openai — user's own API key, billed per token.
 *   3. anthropic — user's own API key.
 *   4. local — self-hosted Ollama / LM Studio.
 *   5. admin-openai — operator's shared key, last-ditch so a user with
 *      no personal config still sees insights.
 *
 * `openai-compatible` is deliberately absent: it resolves only against a
 * base URL the user saved, so a default entry would be dead weight for
 * everyone who never configures one. A picked gateway takes its place ahead
 * of `admin-openai` when the chain is read (`mainChainServing`).
 */
export const PROVIDER_CHAIN_DEFAULT: readonly ProviderChainEntry[] = [
  { providerType: "codex", priority: 1, enabled: true },
  { providerType: "openai", priority: 2, enabled: true },
  { providerType: "anthropic", priority: 3, enabled: true },
  { providerType: "local", priority: 4, enabled: true },
  { providerType: "admin-openai", priority: 5, enabled: true },
];

/**
 * Parse the persisted JSON value into a sorted, deduplicated chain.
 * Tolerant by design — anything malformed collapses to the default
 * rather than 500-ing the request.
 *
 * Sort is stable (Array.prototype.sort guarantee since ES2019) so
 * priority ties preserve insertion order, which matches the UI's
 * drag-handle convention (admin-OpenAI vs user-OpenAI tied = whichever
 * the user dropped first wins).
 */
export function parseProviderChain(
  raw: unknown,
): readonly ProviderChainEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return PROVIDER_CHAIN_DEFAULT;
  }

  const seen = new Set<ProviderChainType>();
  const valid: ProviderChainEntry[] = [];
  for (const item of raw) {
    if (item == null || typeof item !== "object") continue;
    const candidate = item as {
      providerType?: unknown;
      priority?: unknown;
      enabled?: unknown;
      reasoningEffort?: unknown;
    };
    const providerType = candidate.providerType;
    if (typeof providerType !== "string") continue;
    if (!PROVIDER_CHAIN_TYPES.includes(providerType as ProviderChainType)) {
      continue;
    }
    if (seen.has(providerType as ProviderChainType)) continue;
    seen.add(providerType as ProviderChainType);
    const priority =
      typeof candidate.priority === "number" &&
      Number.isFinite(candidate.priority)
        ? candidate.priority
        : valid.length + 1;
    const enabled =
      typeof candidate.enabled === "boolean" ? candidate.enabled : true;
    // A reasoning effort survives only on an entry that may carry one and
    // only with a known value; anything else reads as Default.
    const reasoningEffort =
      isReasoningProviderType(providerType) &&
      isReasoningEffort(candidate.reasoningEffort)
        ? candidate.reasoningEffort
        : undefined;
    valid.push({
      providerType: providerType as ProviderChainType,
      priority,
      enabled,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    });
  }

  if (valid.length === 0) return PROVIDER_CHAIN_DEFAULT;

  return valid.sort((a, b) => a.priority - b.priority);
}

/**
 * Inverse of `parseProviderChain` — produces the JSON the database
 * column stores. Kept as a helper so the writers can't accidentally
 * persist a non-canonical key order.
 */
export function serializeProviderChain(
  chain: readonly ProviderChainEntry[],
): string {
  return JSON.stringify(
    chain.map((e) => ({
      providerType: e.providerType,
      priority: e.priority,
      enabled: e.enabled,
      ...(e.reasoningEffort ? { reasoningEffort: e.reasoningEffort } : {}),
    })),
  );
}

/**
 * The chain to persist after setting (or, with `null`, clearing) one entry's
 * reasoning effort from that provider's own settings form.
 *
 * The setting lives on the chain entry, so a chain that was never customised
 * is materialised from the default first. With `enable`, which the gateway
 * form passes because saving it picks the gateway, the entry is switched on,
 * a new one included, and one switched on here stands where a picked gateway
 * stands (ahead of the operator's key). Otherwise a provider that is not in the chain gets a
 * DISABLED entry to hold the value, inert everywhere but where the provider
 * serves as the picked one (`servesPickedGateway`). Clearing on an absent
 * entry writes nothing new.
 */
export function chainWithReasoningEffort(
  rawChain: unknown,
  providerType: ReasoningProviderType,
  effort: ReasoningEffort | null,
  enable = false,
): ProviderChainEntry[] {
  const chain = parseProviderChain(rawChain).map((e) => ({ ...e }));
  const entry = chain.find((e) => e.providerType === providerType);
  if (entry) {
    if (effort) entry.reasoningEffort = effort;
    else delete entry.reasoningEffort;
    if (enable && !entry.enabled) {
      // Switched on by picking it: it takes the picked gateway's place.
      entry.enabled = true;
      return withPickedGatewayPlaced(
        chain.filter((e) => e !== entry),
        entry,
      );
    }
  } else if (effort) {
    const added = { providerType, priority: 0, enabled: enable };
    if (enable) {
      return withPickedGatewayPlaced(chain, {
        ...added,
        reasoningEffort: effort,
      });
    }
    chain.push({
      ...added,
      priority: Math.max(0, ...chain.map((e) => e.priority)) + 1,
      reasoningEffort: effort,
    });
  }
  return chain;
}

/**
 * `entry` placed where a picked gateway stands when the chain does not place
 * it itself: ahead of the operator's key, so the gateway a person picked
 * answers before the operator's provider does, else last. Priorities are
 * renumbered to the order.
 */
function withPickedGatewayPlaced(
  chain: readonly ProviderChainEntry[],
  entry: ProviderChainEntry,
): ProviderChainEntry[] {
  const at = chain.findIndex((e) => e.providerType === "admin-openai");
  const ordered =
    at === -1
      ? [...chain, entry]
      : [...chain.slice(0, at), entry, ...chain.slice(at)];
  return ordered.map((e, idx) => ({ ...e, priority: idx + 1 }));
}

/**
 * The main chain as it serves: the stored chain (or the default), with the
 * picked gateway in it whenever it serves (`servesPickedGateway`) but the
 * chain does not switch it on itself. The default chain has no gateway entry,
 * and the holder the gateway form writes is disabled, so without this the
 * gateway answered only when every other entry was missing, and the
 * operator's key, which the default chain lists, kept it out for good.
 *
 * The one rule for the gateway's place: resolution, the presence probe and the
 * chain summary the settings and the Coach read all take it from here.
 */
export function mainChainServing(row: {
  aiProvider: string | null;
  aiProviderChain: unknown;
}): ProviderChainEntry[] {
  const chain = parseProviderChain(row.aiProviderChain ?? null);
  const gateway = chain.find((e) => e.providerType === "openai-compatible");
  if (!servesPickedGateway(row) || gateway?.enabled) return [...chain];
  return withPickedGatewayPlaced(
    chain.filter((e) => e !== gateway),
    {
      providerType: "openai-compatible",
      priority: 0,
      enabled: true,
      ...(gateway?.reasoningEffort
        ? { reasoningEffort: gateway.reasoningEffort }
        : {}),
    },
  );
}

/**
 * Whether the OpenAI-compatible gateway picked under Settings, AI serves the
 * main chain: picked, and not switched off by the chain. The default chain has
 * no entry for the gateway, so a chain never saved, or saved while the editor
 * did not list a picked gateway, says nothing about it. A person who removes it
 * in the editor leaves a switched-off entry (the PUT writes it).
 * Nor does a disabled gateway entry that carries a reasoning effort: that is
 * the holder the gateway form wrote for the setting
 * (`chainWithReasoningEffort`), not a switch somebody turned off; the chain
 * editor drops the effort of a gateway it switches off. `mainChainServing`
 * places it.
 */
export function servesPickedGateway(row: {
  aiProvider: string | null;
  aiProviderChain: unknown;
}): boolean {
  if (row.aiProvider?.toUpperCase() !== "OPENAI_COMPATIBLE") return false;
  const gateway = parseProviderChain(row.aiProviderChain ?? null).find(
    (entry) => entry.providerType === "openai-compatible",
  );
  return !gateway || gateway.enabled || gateway.reasoningEffort !== undefined;
}

/**
 * #1417 — whether the main chain's `local` entry may serve. Local's base URL
 * is kept when another provider is picked, so the Local card keeps what was
 * saved for it and a named chain that lists Local still reaches it. The main
 * chain lists `local` by default, though, and a person who picked another
 * provider must not keep sending health data to the Local host they left (or
 * wait on it once it is gone). So in the main chain Local serves only while
 * Local is the picked provider, or while nothing is picked: the settings
 * route never cleared the address on a move to no provider, so such an
 * account kept its Local entry before the address was kept everywhere.
 *
 * A named chain is the person's explicit list and is not gated. Resolution,
 * the presence probe and the chain editor's availability read this, so they
 * cannot disagree about it.
 */
export function localServesMainChain(row: {
  aiProvider: string | null;
}): boolean {
  const picked = row.aiProvider?.toUpperCase() ?? "";
  return picked === "" || picked === "LOCAL";
}
