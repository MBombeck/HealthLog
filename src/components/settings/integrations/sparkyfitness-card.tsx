"use client";

// SparkyFitness nutrition and hydration. Like Nightscout and Dawarich, it is a
// self-hosted address and read-only API key pasted once: HealthLog pulls meals,
// catalog nutrients and daily water intake from it. The card reads the
// consolidated `/api/integrations/status` envelope like every sibling and
// renders the shared integration card. Private-network access is
// operator-owned through `SPARKYFITNESS_PRIVATE_ORIGINS`.

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  BookOpen,
  KeyRound,
  Link2,
  Loader2,
  Plug,
  RefreshCw,
  Unlink,
  Utensils,
} from "lucide-react";

import { SettingsCardActions } from "@/components/settings/_card-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { TagChip } from "@/components/ui/tag-chip";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { ApiError, apiPost } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { NUTRIENTS_HREF } from "@/lib/links/hrefs";
import { queryKeys } from "@/lib/query-keys";

import {
  ActionResultLines,
  useConnectionTest,
  useStandardSync,
} from "./integration-actions";
import {
  IntegrationCard,
  type IntegrationMenuAction,
} from "./integration-card";
import {
  IntegrationCardDescription,
  IntegrationSetupGuideLink,
  integrationDocsHref,
} from "./setup-guide-link";
import { failureStreakFor, type IntegrationStatusViewModel } from "./shared";

/** Error codes the connect route answers, with the sentence each one gets. */
const CONNECT_ERROR_KEYS: Record<string, string> = {
  "sparkyfitness.invalid": "settings.sparkyfitnessErrors.invalid",
  "sparkyfitness.https_required": "settings.dawarichErrors.httpsRequired",
  private_origin_not_approved: "settings.sparkyfitnessErrors.privateOrigin",
  private_origin_not_grantable: "settings.sparkyfitnessErrors.privateOrigin",
  "sparkyfitness.credentials_rejected":
    "settings.sparkyfitnessErrors.credentials",
  "sparkyfitness.unreachable": "settings.sparkyfitnessErrors.unreachable",
  "sparkyfitness.rate_limited": "settings.sparkyfitnessErrors.rateLimited",
  "sparkyfitness.not_connected": "settings.sparkyfitnessErrors.notConnected",
};

function errorKeyOf(error: unknown): string {
  const code =
    error instanceof ApiError && typeof error.meta?.errorCode === "string"
      ? error.meta.errorCode
      : null;
  return (code && CONNECT_ERROR_KEYS[code]) ?? "common.saveFailed";
}

export function SparkyFitnessCard({
  viewModel,
  moduleOff,
}: {
  viewModel?: IntegrationStatusViewModel;
  moduleOff?: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const status = viewModel;
  const connected = status?.connected ?? false;

  const sync = useStandardSync({
    provider: "sparkyfitness",
    i18nPrefix: "settings.sparkyfitness",
    acceptsFullSync: false,
    statusQueryKey: queryKeys.nutrientsRoot(),
  });
  const test = useConnectionTest("/api/sparkyfitness/test");
  const [editing, setEditing] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);

  const disconnect = useMutation({
    mutationFn: async () => {
      await apiPost("/api/sparkyfitness/disconnect");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.integrationsStatus(),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.nutrientsRoot(),
      });
      toastWrittenOutcome(
        "success",
        t("settings.integrationDisconnected", {
          provider: t("settings.sparkyfitness"),
        }),
      );
    },
    onError: (failure) =>
      showErrorToast(
        t("settings.integrationDisconnectFailed", {
          provider: t("settings.sparkyfitness"),
        }),
        { cause: failure },
      ),
  });

  function openForm() {
    setEditing(true);
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      formRef.current
        ?.querySelector<HTMLInputElement>("#sparkyfitness-url")
        ?.focus();
    });
  }

  const operatorApprovalRequired =
    status?.health?.diagnostics.recentCalls[0]?.errorCode ===
    "private_origin_not_approved";

  const form = (
    <SparkyFitnessForm
      formRef={formRef}
      connected={connected}
      configured={status?.configured ?? false}
      onConnected={() => {
        setEditing(false);
      }}
    />
  );

  if (!connected) {
    return (
      <IntegrationCard
        provider="sparkyfitness"
        moduleOff={moduleOff}
        providerName={t("settings.sparkyfitness")}
        icon={Utensils}
        titleAccessory={<TagChip>{t("settings.sparkyfitnessTag")}</TagChip>}
        description={
          <IntegrationCardDescription i18nPrefix="settings.sparkyfitness" />
        }
        loading={viewModel === undefined}
        connected={false}
        health={null}
        setup={
          <>
            <IntegrationSetupGuideLink provider="sparkyfitness" />
            {form}
          </>
        }
      />
    );
  }

  const menu: IntegrationMenuAction[] = [
    ...(operatorApprovalRequired
      ? []
      : [
          {
            id: "sync",
            label: t("settings.sparkyfitnessSync"),
            icon: RefreshCw,
            disabled: sync.syncing,
            onSelect: () => sync.run(false),
          },
          {
            id: "test",
            label: t("settings.testConnection.test"),
            icon: Plug,
            disabled: test.testing,
            onSelect: test.run,
          },
        ]),
    {
      id: "view-data",
      label: t("settings.sparkyfitnessViewData"),
      icon: ArrowRight,
      href: NUTRIENTS_HREF,
    },
    {
      id: "credentials",
      label: t("settings.integrationCard.menu.address"),
      icon: KeyRound,
      onSelect: () => setEditing((open) => !open),
    },
    {
      id: "setup-guide",
      label: t("settings.integrationSetupGuide"),
      icon: BookOpen,
      href: integrationDocsHref("sparkyfitness"),
      external: true,
    },
    {
      id: "disconnect",
      label: t("settings.sparkyfitnessDisconnect"),
      icon: Unlink,
      destructive: true,
      onSelect: () => disconnect.mutate(),
      confirm: {
        title: t("settings.sparkyfitnessDisconnectTitle"),
        body: t("settings.sparkyfitnessDisconnectDescription"),
        confirmLabel: t("settings.sparkyfitnessDisconnect"),
      },
    },
  ];

  const streak = failureStreakFor(status);

  return (
    <IntegrationCard
      provider="sparkyfitness"
      moduleOff={moduleOff}
      providerName={t("settings.sparkyfitness")}
      icon={Utensils}
      titleAccessory={<TagChip>{t("settings.sparkyfitnessTag")}</TagChip>}
      connected
      health={status?.health ?? null}
      primary={{ onReconnect: openForm, onResume: openForm }}
      menu={menu}
      diagnosticsExtra={
        streak
          ? [
              t("settings.integrationCard.details.failureStreak", {
                count: streak.count,
                threshold: streak.threshold,
              }),
            ]
          : undefined
      }
    >
      {operatorApprovalRequired ? (
        <p
          className="text-sm"
          data-testid="sparkyfitness-private-operator-required"
        >
          {t("settings.sparkyfitnessErrors.privateOrigin")}
        </p>
      ) : null}
      <ActionResultLines provider="sparkyfitness" sync={sync} test={test} />
      {editing ? form : null}
    </IntegrationCard>
  );
}

function SparkyFitnessForm({
  formRef,
  connected,
  configured,
  onConnected,
}: {
  formRef: React.RefObject<HTMLFormElement | null>;
  connected: boolean;
  configured: boolean;
  onConnected: () => void;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const connect = useMutation({
    mutationFn: () =>
      apiPost("/api/sparkyfitness/connect", {
        url: url.trim(),
        apiKey: apiKey.trim(),
      }),
    onSuccess: () => {
      setApiKey("");
      toastWrittenOutcome("success", t("settings.sparkyfitnessConnected"));
      queryClient.invalidateQueries({
        queryKey: queryKeys.integrationsStatus(),
      });
      queryClient.invalidateQueries({
        queryKey: queryKeys.nutrientsRoot(),
      });
      onConnected();
    },
    onError: (error) => {
      setErrorMsg(t(errorKeyOf(error)));
    },
  });

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault();
        setErrorMsg(null);
        connect.mutate();
      }}
      className="space-y-3"
      data-testid="sparkyfitness-form"
    >
      <div className="space-y-1.5">
        <Label htmlFor="sparkyfitness-url">
          {t("settings.sparkyfitnessUrl")}
        </Label>
        <Input
          id="sparkyfitness-url"
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={
            configured
              ? t("settings.sparkyfitnessUrlSavedPlaceholder")
              : "https://sparky.example.com"
          }
          maxLength={2048}
          autoComplete="off"
          inputMode="url"
          spellCheck={false}
          autoCapitalize="none"
          enterKeyHint="next"
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sparkyfitness-api-key">
          {t("settings.sparkyfitnessApiKey")}
        </Label>
        <PasswordInput
          id="sparkyfitness-api-key"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={
            configured
              ? t("settings.sparkyfitnessApiKeySavedPlaceholder")
              : undefined
          }
          maxLength={512}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          enterKeyHint="done"
        />
      </div>
      {errorMsg && (
        <p role="alert" className="text-destructive text-sm">
          {errorMsg}
        </p>
      )}
      <SettingsCardActions>
        <Button
          type="submit"
          size="sm"
          variant={connected ? "outline" : "default"}
          disabled={connect.isPending || !url.trim() || !apiKey.trim()}
          data-slot={connected ? undefined : "integration-primary-action"}
          data-action={connected ? undefined : "connect"}
          data-testid="sparkyfitness-connect"
        >
          {connect.isPending ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : connected ? null : (
            <Link2 className="size-3.5" aria-hidden="true" />
          )}
          {connected
            ? t("settings.sparkyfitnessUpdate")
            : t("settings.sparkyfitnessConnect")}
        </Button>
      </SettingsCardActions>
    </form>
  );
}
