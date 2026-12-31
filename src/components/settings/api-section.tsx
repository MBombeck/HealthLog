"use client";

/**
 * Settings → API & tokens: one table of tokens and one card with the API
 * address.
 *
 * Every token the account holds is a row: name, what it may do as one short
 * chip, when it was created, when it was last used, and a menu (Apple Health
 * write-back for a measurement token, revoke). "New token" in the page header
 * opens one flow for every kind this page mints (measurements, workouts,
 * documents): name, access, expiry, then the token, shown once. Medication
 * tokens are still minted on the medication they belong to, and MCP tokens on
 * the MCP page; both are listed and revoked here.
 */

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Braces, ExternalLink, KeyRound } from "lucide-react";

import {
  NEW_TOKEN_PARAM,
  openNewToken,
} from "@/components/settings/api-new-token-button";
import { NewTokenSheet } from "@/components/settings/api-new-token-sheet";
import {
  UnattributedReadingsNotice,
  isMeasurementTokenInfo,
  patchTokenMirror,
} from "@/components/settings/apple-health-mirror-token";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { CopyValueButton } from "@/components/settings/copy-value-button";
import { RowMenu } from "@/components/ui/row-menu";
import {
  AccessTable,
  ScopeChips,
  tokenDates,
  tokenColumns,
  type AccessRow,
} from "@/components/settings/access-table";
import { SettingsCard } from "@/components/settings/settings-card";
import { Button } from "@/components/ui/button";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useInstant } from "@/hooks/use-instant";
import { apiFetchRaw, apiGet } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { useUrlSearch } from "@/lib/url-state";
import type { TokenState } from "@/lib/auth/token-state";

interface ApiTokenInfo {
  id: string;
  name: string;
  permissions: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  revoked: boolean;
  state: TokenState;
  mirrorToAppleHealth: boolean;
}

/** The public API reference. */
const API_REFERENCE_URL = "https://docs.healthlog.dev/reference/api-endpoints/";

export function ApiSection() {
  const search = useUrlSearch();
  return (
    <div className="space-y-4">
      <TokensCard />
      <ApiAddressCard />
      <NewTokenSheet
        open={search.get(NEW_TOKEN_PARAM) === "1"}
        onOpenChange={(open) => openNewToken(open)}
      />
    </div>
  );
}

function TokensCard() {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const instant = useInstant();
  const { isAuthenticated } = useAuth();

  const {
    data: tokens,
    isError,
    error,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: queryKeys.tokens(),
    queryFn: () => apiGet<ApiTokenInfo[]>("/api/tokens"),
    enabled: isAuthenticated,
  });

  const rows: AccessRow[] = (tokens ?? []).map((tok) => ({
    id: tok.id,
    name: tok.name,
    access: <ScopeChips permissions={tok.permissions} />,
    ...tokenDates(tok, t, fmt.date, instant),
    closed: tok.state === "revoked",
    menu: tok.state === "revoked" ? undefined : <TokenMenu token={tok} />,
  }));

  return (
    <SettingsCard flush data-slot="api-tokens-card">
      <SettingsCardHeader
        anchor="api-tokens"
        icon={KeyRound}
        title={t("settings.tokenList.title")}
        rows
      />
      {isError ? (
        <div className="border-t px-4 py-4 md:px-6">
          <QueryErrorRow inset error={error} onRetry={() => void refetch()} />
        </div>
      ) : isLoading ? (
        <div
          className="border-t px-4 py-4 md:px-6"
          data-testid="settings-api-tokens-loading"
        >
          <Skeleton className="h-24 w-full" />
        </div>
      ) : rows.length === 0 ? (
        <div className="border-t px-4 py-4 md:px-6">
          <EmptyState
            variant="plain"
            title={t("settings.tokenList.empty")}
            data-testid="settings-api-tokens-active-empty"
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openNewToken(true)}
              >
                {t("settings.tokenList.newToken")}
              </Button>
            }
          />
        </div>
      ) : (
        <AccessTable
          rows={rows}
          caption={t("settings.tokenList.caption")}
          columns={tokenColumns(t)}
          showClosedLabel={(count) =>
            t("settings.revokedTokensTitle", { count })
          }
          hideClosedLabel={t("settings.tokenList.hideRevoked")}
          testId="settings-api-tokens-table"
          rowTestId="settings-api-token-row"
          toggleTestId="settings-api-tokens-show-revoked"
        />
      )}
      <UnattributedReadingsNotice className="border-t px-4 py-3 md:px-6" />
    </SettingsCard>
  );
}

/** A row's menu: the Apple Health write-back (measurement tokens) and revoke. */
function TokenMenu({ token }: { token: ApiTokenInfo }) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [savingMirror, setSavingMirror] = useState(false);
  const measurement = isMeasurementTokenInfo(token.permissions);

  async function revoke() {
    try {
      const res = await apiFetchRaw(`/api/tokens/${token.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        showErrorToast(t("settings.tokenRevokeFailed"), { cause: res });
        return;
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.tokens() });
    } catch (failure) {
      showErrorToast(t("settings.tokenRevokeFailed"), { cause: failure });
    }
  }

  async function setMirror(next: boolean) {
    setSavingMirror(true);
    try {
      await patchTokenMirror(token.id, next);
      await queryClient.invalidateQueries({ queryKey: queryKeys.tokens() });
    } catch (failure) {
      showErrorToast(t("settings.measurementsToken.appleHealth.updateFailed"), {
        cause: failure,
      });
    } finally {
      setSavingMirror(false);
    }
  }

  return (
    <RowMenu
      label={t("settings.tokenList.menuLabel", { name: token.name })}
      remove={{
        label: t("settings.tokenRevokeAction"),
        title: t("settings.tokenRevoke"),
        body: t("settings.tokenRevokeDescription"),
        onConfirm: () => void revoke(),
      }}
      slot="settings-api-token"
    >
      {measurement ? (
        <DropdownMenuCheckboxItem
          checked={token.mirrorToAppleHealth}
          disabled={savingMirror}
          onCheckedChange={(next) => void setMirror(next === true)}
          data-slot="apple-health-mirror-switch"
        >
          {t("settings.measurementsToken.appleHealth.label")}
        </DropdownMenuCheckboxItem>
      ) : null}
    </RowMenu>
  );
}

function ApiAddressCard() {
  const { t } = useTranslations();
  const [origin] = useState(() =>
    typeof window === "undefined" ? "" : window.location.origin,
  );
  const address = `${origin}/api`;
  return (
    <SettingsCard flush data-slot="api-address-card">
      <SettingsCardHeader
        anchor="api-address"
        icon={Braces}
        title={t("settings.tokenList.api.title")}
        rows
      />
      <div className="flex min-h-14 items-center gap-3 border-t px-4 py-2 md:px-6">
        <span className="shrink-0 text-sm font-medium">
          {t("settings.tokenList.api.address")}
        </span>
        <code
          className="text-muted-foreground min-w-0 flex-1 truncate text-right font-mono text-sm"
          data-testid="api-address"
        >
          {address}
        </code>
        <CopyValueButton
          value={address}
          label={t("settings.tokenList.api.copyAddress")}
          testId="api-address-copy"
        />
      </div>
      <div className="flex min-h-14 items-center gap-3 border-t px-4 py-2 md:px-6">
        <span className="min-w-0 flex-1 text-sm font-medium">
          {t("settings.tokenList.api.endpoints")}
        </span>
        <Button asChild variant="outline" size="sm">
          <a href={API_REFERENCE_URL} target="_blank" rel="noopener noreferrer">
            {t("settings.tokenList.api.openReference")}
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        </Button>
      </div>
    </SettingsCard>
  );
}
