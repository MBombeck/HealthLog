"use client";

/**
 * v1.23 — Settings → account → "Security activity".
 *
 * A read-only feed of the user's recent account-security events (sign-ins, MFA
 * changes, password changes, session revocations, exports, deletions) from the
 * shared `GET /api/auth/me/security-activity` endpoint. Each row shows a
 * readable action label, the resolved location, the masked IP, and the time.
 */
import { useInstant } from "@/hooks/use-instant";
import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ShieldCheck } from "lucide-react";

import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import {
  DISCLOSURE_HEADER,
  DisclosureTitle,
} from "@/components/settings/security-sessions-card";
import { EmptyState } from "@/components/ui/empty-state";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useTranslations, useFormatters } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiGetList } from "@/lib/api/api-fetch";
import { ListCapNotice } from "@/components/ui/list-cap-notice";

interface ActivityRow {
  action: string;
  createdAt: string;
  location: string | null;
  ipMasked: string | null;
  carrier: string | null;
}

/** Map an audit action onto a stable, translatable label key. */
function actionLabelKey(action: string): string {
  if (action === "auth.login.new_device")
    return "settings.security.action.newDevice";
  if (action === "auth.login.failed")
    return "settings.security.action.loginFailed";
  // v1.42 (#959) — claiming a managed profile is the account's first sign-in.
  if (
    action.startsWith("auth.login") ||
    action === "auth.register" ||
    action === "auth.claim"
  )
    return "settings.security.action.login";
  if (action.startsWith("auth.password"))
    return "settings.security.action.passwordChange";
  if (action === "auth.mfa.sso_choice.provider")
    return "settings.security.action.ssoFactorOff";
  if (action === "auth.mfa.sso_choice.app")
    return "settings.security.action.ssoFactorOn";
  if (action.startsWith("auth.mfa")) return "settings.security.action.mfa";
  if (action.startsWith("auth.session"))
    return "settings.security.action.sessionRevoke";
  if (action.startsWith("auth.token") || action.startsWith("auth.bearer"))
    return "settings.security.action.token";
  if (action === "user.account.delete")
    return "settings.security.action.accountDelete";
  if (action === "user.data.clear") return "settings.security.action.dataClear";
  if (action.includes("export")) return "settings.security.action.export";
  return "settings.security.action.other";
}

export function SecurityActivityCard({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const instant = useInstant();
  // Collapsed by default — the feed opens only on demand, keeping the security
  // surface skimmable. UI-only state; nothing is persisted across reloads.
  const [open, setOpen] = useState(false);
  const regionId = useId();

  const {
    data: page,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: queryKeys.securityActivity(),
    queryFn: () =>
      apiGetList<{ events: ActivityRow[] }>("/api/auth/me/security-activity"),
    enabled: isAuthenticated,
  });

  const events = page?.data.events ?? [];

  return (
    <SettingsCard flush data-slot="settings-security-activity-card">
      {/* The header is the card's one row: the whole line opens the list. */}
      <SettingsCardHeader
        rows
        anchor="security-activity"
        icon={ShieldCheck}
        title={
          <DisclosureTitle
            open={open}
            onToggle={() => setOpen((v) => !v)}
            controls={regionId}
            slot="settings-security-activity-toggle"
          >
            {t("settings.security.activityTitle")}
          </DisclosureTitle>
        }
        className={DISCLOSURE_HEADER}
      />
      <div
        id={regionId}
        hidden={!open}
        className="border-border/70 space-y-4 border-t px-4 py-4 md:px-6"
      >
        {isLoading && (
          <Loader2 className="text-muted-foreground h-5 w-5 animate-spin motion-reduce:animate-none" />
        )}

        {isError && (
          <QueryErrorRow
            inset
            error={error}
            message={t("settings.security.activityLoadError")}
            onRetry={() => refetch()}
          />
        )}

        {!isLoading && !isError && events.length === 0 && (
          <EmptyState
            variant="plain"
            title={t("settings.security.activityEmpty")}
          />
        )}

        {events.length > 0 && (
          <ul className="divide-border divide-y">
            {events.map((e, idx) => (
              <li
                key={`${e.action}-${e.createdAt}-${idx}`}
                className="flex items-center justify-between gap-3 py-2"
                data-slot="security-activity-row"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate text-sm font-medium">
                    {t(actionLabelKey(e.action))}
                  </p>
                  <p className="text-muted-foreground truncate text-xs">
                    {[
                      e.location ?? t("settings.security.unknownLocation"),
                      e.ipMasked,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                </div>
                <p className="text-muted-foreground shrink-0 text-xs">
                  {instant(e.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
        <ListCapNotice cap={page?.cap} />
      </div>
    </SettingsCard>
  );
}
