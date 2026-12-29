"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { resolveInitialTimezone } from "@/components/settings/account-section/account-section-utils";
import { TimezonePicker } from "@/components/settings/timezone-picker";
import { InlineAction } from "@/components/ui/inline-action";
import { useAuth } from "@/hooks/use-auth";
import { useMounted } from "@/hooks/use-mounted";
import { ApiError, apiFetchRaw, throwApiError } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { invalidateAfterBulkWrite, queryKeys } from "@/lib/query-keys";
import { storeTimezone } from "@/lib/timezone-mirror";
import { DEFAULT_TIMEZONE, detectBrowserTimezone } from "@/lib/tz/format";

/**
 * The profile timezone as a Display preference: it saves the moment it
 * changes, like the language, units and formats beside it.
 *
 * Until v1.44 it sat in the profile form and waited for that form's Save,
 * which made it the one display preference that did not take effect on
 * change. Persistence is unchanged (`PUT /api/auth/me/timezone`, the route
 * that owns the IANA validation). The local mirror is written on success so
 * every rendered timestamp repaints in the same tab before the `/me`
 * refetch confirms it (issue #490).
 *
 * The select shows the stored zone: a value on screen is a value that is
 * saved. The form used to pre-fill the device's zone over the untouched
 * default and save it with the next profile save; that suggestion stays,
 * as a one-tap offer under the select (`resolveInitialTimezone` decides
 * when), instead of an unsaved value dressed as the current one.
 */
export function TimezoneSelect({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [optimistic, setOptimistic] = useState<string | null>(null);

  const value = optimistic ?? user?.timezone ?? DEFAULT_TIMEZONE;

  const mutation = useMutation({
    mutationFn: async (next: string) => {
      const res = await apiFetchRaw("/api/auth/me/timezone", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: next }),
      });
      if (!res.ok) await throwApiError(res);
      return next;
    },
    onSuccess: async (next) => {
      storeTimezone(next);
      toastWrittenOutcome("success", t("settings.timezoneSaved"));
      // The server words units and days into the answers it caches, so every
      // read is stale. The choice stays on screen until the account is back.
      void invalidateAfterBulkWrite(queryClient);
      await queryClient.invalidateQueries({ queryKey: queryKeys.authMe() });
      setOptimistic(null);
    },
    onError: (err) => {
      setOptimistic(null);
      // Only a refused value is an unknown zone; a lost connection is not.
      const refused = err instanceof ApiError && err.status === 422;
      showErrorToast(
        refused
          ? t("settings.timezoneInvalid")
          : localizedApiError(err, t, "common.networkError"),
        { cause: err },
      );
    },
  });

  function handleChange(next: string) {
    if (next === value || mutation.isPending || !isAuthenticated) return;
    setOptimistic(next);
    mutation.mutate(next);
  }

  // The device zone is read after hydration so both renders agree.
  const mounted = useMounted();
  const suggestion = mounted
    ? resolveInitialTimezone(user?.timezone, detectBrowserTimezone())
    : value;

  return (
    <div className="space-y-1">
      <TimezonePicker value={value} onChange={handleChange} />
      {suggestion !== value && optimistic === null ? (
        <InlineAction
          tone="primary"
          size="xs"
          data-slot="timezone-use-device"
          disabled={mutation.isPending || !isAuthenticated}
          onClick={() => handleChange(suggestion)}
        >
          {t("settings.timezoneUseDevice", { zone: suggestion })}
        </InlineAction>
      ) : null}
    </div>
  );
}
