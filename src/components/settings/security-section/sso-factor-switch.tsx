"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { apiPut } from "@/lib/api/api-fetch";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import { localizedApiError } from "@/lib/api/localized-error";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { recentProofErrorMessage, useRecentProof } from "./use-recent-proof";

/** The `ssoSecondFactor` block of `GET /api/auth/me/mfa`. */
export interface SsoSecondFactorStatus {
  choosable: boolean;
  askAtSsoSignIn: boolean;
}

/**
 * "Also ask at SSO sign-in": the way back from the sign-in question (#2066),
 * a switch row inside the card of the factor SSO asks for. Rendered only
 * while the server says the choice is open to the account. Either direction
 * needs the factor proved within five minutes; when it is older, the shared
 * re-proof dialog asks first and the change follows.
 */
export function SsoFactorSwitch({
  status,
}: {
  status: SsoSecondFactorStatus | undefined;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const recentProof = useRecentProof({
    description: t("settings.reproof.descriptionChange"),
  });

  const update = useMutation({
    // Confirms in place: the switch shows the stored state.
    meta: CONFIRMS_INLINE,
    mutationFn: (ask: boolean) =>
      recentProof.run(() =>
        apiPut("/api/auth/me/sso-second-factor", {
          choice: ask ? "APP" : "PROVIDER",
          source: "settings",
        }),
      ),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.mfaStatus() });
    },
    onError: (err) => {
      setError(
        recentProofErrorMessage(
          err,
          localizedApiError(err, t, "common.unknownError"),
        ),
      );
    },
  });

  if (!status?.choosable) return null;

  const checked = update.isPending ? update.variables : status.askAtSsoSignIn;

  return (
    <>
      {recentProof.dialog}
      <SettingRows className="border-y">
        <SwitchRow
          id="sso-factor-ask"
          data-testid="sso-factor-switch"
          label={t("settings.security.ssoFactor.ask")}
          checked={checked}
          disabled={update.isPending}
          onCheckedChange={(v) => update.mutate(v)}
        />
      </SettingRows>
      {error && (
        <div
          role="alert"
          className="text-destructive flex items-center gap-2 text-sm"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}
    </>
  );
}
