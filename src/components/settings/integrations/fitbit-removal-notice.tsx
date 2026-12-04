"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowRight } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { InlineAction } from "@/components/ui/inline-action";
import { SettingsCard } from "@/components/settings/settings-card";
import { apiPost } from "@/lib/api/api-fetch";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

/**
 * The note an account that had Fitbit connected finds at the top of
 * Settings → Integrations once the integration is gone. Google turned the
 * Fitbit Web API off on 30 October 2026; the note says so, says the imported
 * data stays, and names the two ways to keep Fitbit data coming: the Google
 * Health card on this page and the Health Connect import. The server decides
 * whether it shows (`fitbitRemovalNotice` on the integrations overview and the status envelope); dismissing
 * it clears the flag for good.
 */
export function FitbitRemovalNotice() {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const dismiss = useMutation({
    // Confirms in place: the note goes once the status refetches.
    meta: CONFIRMS_INLINE,
    mutationFn: () =>
      apiPost<{ dismissed: true }>(
        "/api/integrations/fitbit-removal-notice/dismiss",
      ),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.integrationsStatus(),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.integrationsOverview(),
        }),
      ]),
    onError: () => showErrorToast(t("settings.fitbitRemoval.dismissFailed")),
  });
  return (
    <FitbitRemovalNoticeView
      dismissing={dismiss.isPending}
      onDismiss={() => dismiss.mutate()}
    />
  );
}

/** The note itself, without the request behind the dismiss button. */
export function FitbitRemovalNoticeView({
  dismissing,
  onDismiss,
}: {
  dismissing: boolean;
  onDismiss: () => void;
}) {
  const { t } = useTranslations();
  return (
    <SettingsCard
      as="section"
      role="note"
      aria-labelledby="fitbit-removal-notice-title"
      data-testid="fitbit-removal-notice"
      className="gap-2 text-sm md:gap-2"
    >
      <h3 id="fitbit-removal-notice-title" className="font-medium">
        {t("settings.fitbitRemoval.title")}
      </h3>
      <p>{t("settings.fitbitRemoval.body")}</p>
      <p>{t("settings.fitbitRemoval.ways")}</p>
      {/* No row gap: each action already carries the 44 px touch floor, so a
          gap on top stacked them far apart once they wrapped on a phone. */}
      <div className="flex flex-wrap items-center gap-x-4">
        <InlineAction asChild size="sm">
          <a href="#google-health" data-testid="fitbit-removal-to-google">
            {t("settings.fitbitRemoval.toGoogleHealth")}
            <ArrowDown className="size-3" aria-hidden="true" />
          </a>
        </InlineAction>
        <InlineAction asChild size="sm">
          <Link
            href="/settings/export#import-health-connect"
            data-testid="fitbit-removal-to-health-connect"
          >
            {t("settings.fitbitRemoval.toHealthConnect")}
            <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
        </InlineAction>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={dismissing}
          onClick={onDismiss}
          data-testid="fitbit-removal-dismiss"
        >
          {t("settings.fitbitRemoval.dismiss")}
        </Button>
      </div>
    </SettingsCard>
  );
}
