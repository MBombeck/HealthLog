"use client";

/**
 * The single dropdown-driven configuration card. Replaces the
 * v1.4.15-vintage two-card layout (Codex connect at the top, personal
 * provider form at the bottom) per the maintainer's
 * `feedback_settings_no_split.md`: one provider Select, one matching
 * form below, one fallback-chain card at the bottom.
 *
 * The active-provider Select is URL-synced via `?provider=…` so deep
 * links to a specific config form work, the SSR test can drive the
 * branch deterministically, and a refresh keeps the user on the form
 * they were editing.
 */

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";

import { StatusChip } from "@/components/ui/status-chip";
import { Skeleton } from "@/components/ui/skeleton";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

import { AdminOpenAIProviderForm } from "./admin-openai-provider-form";
import { AiConsentCard } from "./ai-consent-card";
import { AiUsageCard } from "./ai-usage-card";
import { AnthropicProviderForm } from "./anthropic-provider-form";
import { AutoReadCard } from "./auto-read-card";
import { CentralCodexSwitch } from "./central-codex-switch";
import { CodexProviderForm } from "./codex-provider-form";
import { CompatProviderForm } from "./compat-provider-form";
import { FallbackChainCard } from "./fallback-chain-card";
import { NamedChainsCard, useNamedChainsQuery } from "./named-chains-card";
import { LocalProviderForm } from "./local-provider-form";
import { OpenAIProviderForm } from "./openai-provider-form";
import { ResponseTimeoutCard } from "./response-timeout-card";
import { CoachBudgetCard } from "./coach-budget-card";
import { RuntimeActionsRow } from "./runtime-actions-row";
import {
  PROVIDER_TYPES,
  isProviderType,
  type InsightsSettings,
  type ProviderChainData,
  type ProviderType,
  type UserAIProvider,
} from "./shared";
import { writeUrlState } from "@/lib/url-state";

export function AiInsightsCard({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();

  // A read failure must surface, not be swallowed into a null that renders the
  // default provider form as if the account were configured that way (§6). The
  // queryFns throw on a non-OK response so the query reports `isError`, and the
  // card paints an honest error instead of a misleading form.
  const {
    data: insightsSettings,
    isPending: settingsPending,
    isError: settingsError,
    error: settingsFailure,
    refetch: refetchSettings,
  } = useQuery({
    queryKey: queryKeys.insightsSettings(),
    queryFn: () => apiGet<InsightsSettings>("/api/insights/settings"),
    enabled: isAuthenticated,
  });

  const {
    data: userProvider,
    isPending: providerPending,
    isError: providerError,
    error: providerFailure,
    refetch: refetchProvider,
  } = useQuery({
    queryKey: queryKeys.userAiProvider(),
    queryFn: () => apiGet<UserAIProvider>("/api/user/ai-provider"),
    enabled: isAuthenticated,
  });

  const {
    data: chainData,
    isPending: chainPending,
    isError: chainError,
    error: chainFailure,
    refetch: refetchChain,
  } = useQuery({
    queryKey: queryKeys.insightsProviderChain(),
    queryFn: () => apiGet<ProviderChainData>("/api/insights/provider-chain"),
    enabled: isAuthenticated,
  });

  const namedChains = useNamedChainsQuery(isAuthenticated);

  const hasReadError = settingsError || providerError || chainError;
  // The cards below the provider card size themselves from these reads (the
  // chain rows, the provider form). Painting them before the reads land
  // moved every card under the cursor once they did, so the page holds one
  // placeholder in the provider card until all three have settled.
  const readsPending =
    isAuthenticated && (settingsPending || providerPending || chainPending);
  function retryReads() {
    void refetchSettings();
    void refetchProvider();
    void refetchChain();
  }

  // No consent is granted from here. Until v1.43.2 this card posted to
  // `/api/consent/ai/web` on every mount and minted a receipt nobody had
  // agreed to; the question is now asked by `AiConsentRequest` inside the
  // consent card below, and only its "Agree" button grants.

  // The Select is URL-driven so the SSR test can pick the branch and
  // a deep link works. Default = `?provider=…` query param when the
  // user navigated here intentionally, else the chain's active entry,
  // else "codex". The seed-on-data-arrival pattern below avoids
  // setState-in-effect (lint rule `react-hooks/set-state-in-effect`)
  // by reading the resolved value at render time against a `seededFor`
  // marker, so we only re-seed when the relevant inputs changed.
  const queryProvider = searchParams?.get("provider") ?? null;
  const [selectedProvider, setSelectedProvider] = useState<ProviderType>(() =>
    isProviderType(queryProvider) ? queryProvider : "codex",
  );
  const seedKey = `${queryProvider ?? ""}|${chainData?.activeProvider ?? ""}`;
  const [seededFor, setSeededFor] = useState<string>(seedKey);
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    if (isProviderType(queryProvider)) {
      setSelectedProvider(queryProvider);
    } else {
      // The active provider can be one the picker does not list (the
      // operator's Codex), which must not become the picked value.
      const active = chainData?.activeProvider ?? null;
      if (isProviderType(active)) setSelectedProvider(active);
    }
  }

  function pickProvider(next: ProviderType) {
    setSelectedProvider(next);
    writeUrlState((params) => params.set("provider", next));
  }

  // v1.42 — one card per concern, each with one action row at its foot
  // (design standards §12/§13), not one card holding seven grey panels.
  return (
    <div className="space-y-4">
      <SettingsCard data-slot="ai-provider-card">
        <SettingsCardHeader
          anchor="ai-provider"
          icon={Sparkles}
          title={t("settings.ai.activeProviderHeading")}
          status={
            <ProviderStatusChip
              settings={insightsSettings}
              activeProvider={chainData?.activeProvider ?? null}
            />
          }
        />
        {hasReadError ? (
          <QueryErrorRow
            inset
            error={settingsFailure ?? providerFailure ?? chainFailure}
            onRetry={retryReads}
          />
        ) : readsPending ? (
          <Skeleton className="h-40 w-full rounded-lg" />
        ) : (
          <>
            <ActiveProviderSelect
              value={selectedProvider}
              onChange={pickProvider}
            />
            <ProviderConfigCard
              provider={selectedProvider}
              insightsSettings={insightsSettings}
              userProvider={userProvider}
            />
          </>
        )}
      </SettingsCard>

      {hasReadError || readsPending ? null : (
        <>
          <FallbackChainCard
            chain={chainData?.configuredChain ?? []}
            pickedProvider={userProvider?.provider ?? null}
            selected={selectedProvider}
            onSelect={pickProvider}
          />
          <NamedChainsCard query={namedChains} />

          {/* v1.43 (#1217) — how much background AI work the account
              asks for: one setting, three levels. */}
          <AiUsageCard />

          {/* v1.22 (#89) — per-user response timeout (mainly for slow
              local/self-hosted backends). */}
          <ResponseTimeoutCard userProvider={userProvider} />
          <CoachBudgetCard userProvider={userProvider} />

          {/* Read uploaded vault documents automatically with AI (opt-in). */}
          <AutoReadCard />

          {/* Use the operator's shared central Codex connection (opt-in; only
              renders when the operator has connected it). */}
          <CentralCodexSwitch settings={insightsSettings} />

          {/* The standing consent and the one control that withdraws it. It
              sits after the provider cards because it governs all of them. */}
          <AiConsentCard isAuthenticated={isAuthenticated} />

          <RuntimeActionsRow
            provider={selectedProvider}
            userProvider={userProvider}
            canRegenerate={
              insightsSettings?.codexStatus === "connected" ||
              insightsSettings?.hasAdminKey ||
              Boolean(userProvider?.provider)
            }
            privacyMode={insightsSettings?.privacyMode ?? "aggregated"}
            lastInsightAt={insightsSettings?.lastInsightAt ?? null}
            onRegenerated={() =>
              queryClient.invalidateQueries({
                queryKey: queryKeys.insightsRoot(),
              })
            }
            onPrivacyChanged={() =>
              queryClient.invalidateQueries({
                queryKey: queryKeys.insightsRoot(),
              })
            }
          />
        </>
      )}
    </div>
  );
}

function ProviderStatusChip({
  settings,
  activeProvider,
}: {
  settings: InsightsSettings | null | undefined;
  activeProvider: ProviderType | null;
}) {
  const { t } = useTranslations();
  if (!settings) return null;
  // An expired ChatGPT sign-in on the provider in use is the one error this
  // card can see; any other provider in use, or the operator's, is active.
  const tone =
    activeProvider === "codex" && settings.codexStatus === "expired"
      ? "error"
      : activeProvider !== null || settings.hasAdminKey
        ? "active"
        : "off";
  // The chip names the provider a request asks first, since neither the picker
  // below it nor the chain's first row says so: the picker only opens a form,
  // and a chain row without a sign-in or key is passed over.
  return (
    <StatusChip
      tone={tone}
      label={
        tone === "active" && activeProvider
          ? t(`settings.ai.providerChain.types.${activeProvider}`)
          : undefined
      }
      // The header keeps title and status on one row, so on a phone a long
      // provider name takes a second line in the chip, not the title's room.
      className="max-w-[36vw] text-center whitespace-normal sm:max-w-none"
      data-slot="ai-provider-status"
    />
  );
}

/**
 * The single Pulldown that drives every form below it: a settings row whose
 * value is the choice, a native select, so the SSR-only settings test renders
 * deterministically without a portal-based Radix tree.
 */
function ActiveProviderSelect({
  value,
  onChange,
}: {
  value: ProviderType;
  onChange: (next: ProviderType) => void;
}) {
  const { t } = useTranslations();
  return (
    <SettingRows>
      <SettingRow
        label={t("settings.ai.activeProviderLabel")}
        labelFor="ai-active-provider-select"
        trailing={
          <RowValueSelect
            id="ai-active-provider-select"
            data-testid="ai-active-provider-select"
            className="h-11 sm:h-9"
            value={value}
            onChange={(e) => {
              const next = e.target.value;
              if (isProviderType(next)) onChange(next);
            }}
          >
            {PROVIDER_TYPES.map((p) => (
              <option key={p} value={p}>
                {t(`settings.ai.providerSelect.${p}` as const)}
              </option>
            ))}
          </RowValueSelect>
        }
      />
    </SettingRows>
  );
}

/**
 * Switch-rendered provider configuration. The component is the
 * "form below adapts dynamically" half of the maintainer's pulldown contract:
 * pick Codex → see Codex form; pick OpenAI → see API-key + model
 * dropdown. The card frame is the same in every
 * branch so transitions feel like updating a single concept rather
 * than swapping pages.
 */
function ProviderConfigCard({
  provider,
  insightsSettings,
  userProvider,
}: {
  provider: ProviderType;
  insightsSettings: InsightsSettings | null | undefined;
  userProvider: UserAIProvider | null | undefined;
}) {
  return (
    <div className="space-y-4" data-slot="ai-provider-config">
      {provider === "codex" && (
        <CodexProviderForm settings={insightsSettings} />
      )}
      {provider === "openai" && (
        <OpenAIProviderForm userProvider={userProvider} />
      )}
      {provider === "anthropic" && (
        <AnthropicProviderForm userProvider={userProvider} />
      )}
      {provider === "local" && (
        <LocalProviderForm userProvider={userProvider} />
      )}
      {provider === "openai-compatible" && (
        <CompatProviderForm userProvider={userProvider} />
      )}
      {provider === "admin-openai" && (
        <AdminOpenAIProviderForm hasAdminKey={insightsSettings?.hasAdminKey} />
      )}
    </div>
  );
}
