"use client";

import { useQuery } from "@tanstack/react-query";
import { Key } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Skeleton } from "@/components/ui/skeleton";
import type { Formatters } from "@/lib/format-locale";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import {
  AccessTable,
  ScopeChips,
  accessMeta,
  tokenColumns,
  type AccessRow,
} from "@/components/settings/access-table";
import { useInstant } from "@/hooks/use-instant";
import { useTranslations, useFormatters } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { type ApiTokenInfo } from "./_shared";
import { apiGet } from "@/lib/api/api-fetch";

/**
 * F-18 (v1.4.19): the auto-login flow names tokens
 * "web auto-login 2026-05-05T19:46:20.603Z" / "iOS auto-login …" by
 * suffixing the issuing call's `Date.now().toISOString()`. That suffix
 * makes the admin list look like debug output. Reformat to
 * "iOS auto-login · 05.05.2026 19:46" while leaving any non-ISO suffix
 * (manual names, device fingerprints, etc.) untouched.
 */
// v1.4.22 — broaden the ISO match to include non-Z
// offsets (e.g. `+02:00`, `-05:30`). The previous regex only matched
// UTC (`Z`), so a token name carrying a local-tz timestamp slipped
// through unformatted and rendered the raw `2026-05-05T19:46:20.603+02:00`
// suffix instead of the locale-aware `05.05.2026 21:46` chunk.
const TOKEN_NAME_ISO_RE =
  /^(.+?)\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))(.*)$/;

/**
 * Issue #66 (date-format sweep) — this used to hard-code `de-DE` +
 * `Europe/Berlin`, so a non-German admin saw a German-formatted
 * timestamp baked into the token name regardless of their own locale
 * or profile timezone. Routes through the same `fmt.dateTime` every
 * other surface renders through, so the admin's locale, hour-cycle
 * preference, and profile timezone all apply here too.
 */
function formatTokenName(name: string, fmt: Formatters): string {
  const match = TOKEN_NAME_ISO_RE.exec(name);
  if (!match) return name;
  const [, prefix, iso, rest] = match;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return name;
  // `fmt.dateTime` emits "05.05.2026, 21:46" — strip the comma so the
  // suffix reads as a single date+time chunk.
  const stamp = fmt.dateTime(d).replace(",", "");
  const formatted = `${prefix}, ${stamp}`;
  return rest && rest.trim() ? `${formatted} ${rest.trim()}` : formatted;
}

/**
 * Every token on the instance, in the list the owner sees under Settings >
 * API & tokens (`AccessTable`), with whose token it is in front. Read-only:
 * an owner revokes their own.
 */
export function ApiTokenOverviewSection() {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const instant = useInstant();
  const {
    data: tokens,
    isError,
    error,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: queryKeys.adminTokens(),
    queryFn: () => apiGet<ApiTokenInfo[]>("/api/admin/tokens"),
  });

  const rows: AccessRow[] = (tokens ?? []).map((token) => ({
    id: token.id,
    name: formatTokenName(token.name, fmt),
    owner: token.user.username,
    access: <ScopeChips permissions={token.permissions} />,
    date: fmt.date(token.createdAt),
    meta: accessMeta(token.state, token.lastUsedAt, t, instant),
    closed: token.state === "revoked",
  }));

  return (
    <SettingsCard flush data-slot="admin-api-tokens-card">
      <SettingsCardHeader icon={Key} title={t("admin.apiTokens")} rows />
      {isError ? (
        <div className="border-t px-4 py-4 md:px-6">
          <QueryErrorCard error={error} onRetry={() => void refetch()} />
        </div>
      ) : isLoading ? (
        <div className="border-t px-4 py-4 md:px-6">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : rows.length === 0 ? (
        <div className="border-t px-4 py-4 md:px-6">
          <EmptyState variant="plain" title={t("admin.tokensEmptyTitle")} />
        </div>
      ) : (
        <AccessTable
          rows={rows}
          caption={t("admin.apiTokens")}
          columns={{ ...tokenColumns(t), owner: t("admin.tokenUser") }}
          showClosedLabel={(count) =>
            t("settings.revokedTokensTitle", { count })
          }
          hideClosedLabel={t("settings.tokenList.hideRevoked")}
          testId="admin-api-tokens-table"
          rowTestId="admin-api-token-row"
          toggleTestId="admin-api-tokens-show-revoked"
        />
      )}
    </SettingsCard>
  );
}
