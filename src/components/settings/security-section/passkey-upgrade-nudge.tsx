"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, X } from "lucide-react";

import { SettingsCard } from "@/components/settings/settings-card";
import { Button } from "@/components/ui/button";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiPost } from "@/lib/api/api-fetch";
import { CONFIRMS_INLINE, TOASTS_ERROR } from "@/lib/api/mutation-feedback";

/**
 * One-time, dismissible "add a passkey" prompt. Shown only when the account
 * has no passkey registered and has not dismissed the nudge before. Dismissal
 * is persisted on the user (`passkeyUpgradeNudgeDismissed`).
 */
export function PasskeyUpgradeNudge() {
  const { t } = useTranslations();
  const queryClient = useQueryClient();

  const dismiss = useMutation({
    meta: TOASTS_ERROR,
    // Confirms in place: the prompt goes once the status refetches.
    meta: CONFIRMS_INLINE,
    mutationFn: async () => {
      await apiPost("/api/auth/me/passkey-nudge/dismiss");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.mfaStatus() });
    },
  });

  return (
    <SettingsCard flush>
      <SettingRows>
        <SettingRow
          icon={Fingerprint}
          label={t("settings.security.passkeyNudge.title")}
          trailing={
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0"
              onClick={() => dismiss.mutate()}
              disabled={dismiss.isPending}
              aria-label={t("common.dismiss")}
            >
              <X className="h-4 w-4" />
            </Button>
          }
        />
      </SettingRows>
    </SettingsCard>
  );
}
