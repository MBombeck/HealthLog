"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { showErrorToast } from "@/lib/errors/error-toast";

import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow } from "@/components/ui/setting-row";
import { useAuth } from "@/hooks/use-auth";
import { storeWeekStart } from "@/hooks/use-week-start";
import { useTranslations } from "@/lib/i18n/context";
import { weekdayName } from "@/lib/i18n/weekdays";
import { WEEK_START_OPTIONS, type WeekStartPreference } from "@/lib/week-start";
import { invalidateAfterBulkWrite, queryKeys } from "@/lib/query-keys";
import { apiFetchRaw, readApiError } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";

/**
 * First day of the week (#1809), a row beside the date format. Saving PATCHes
 * the profile and writes the local mirror at once, so every calendar, picker
 * and week chart repaints without waiting for the `/me` refetch.
 */
export function WeekStartSelect({
  isAuthenticated,
  id = "week-start",
}: {
  isAuthenticated: boolean;
  id?: string;
}) {
  const { t, locale } = useTranslations();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [optimistic, setOptimistic] = useState<WeekStartPreference | null>(
    null,
  );
  const value: WeekStartPreference = optimistic ?? user?.weekStart ?? "AUTO";

  const mutation = useMutation({
    mutationFn: async (next: WeekStartPreference) => {
      const res = await apiFetchRaw("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weekStart: next }),
      });
      if (!res.ok) throw await readApiError(res);
      return next;
    },
    onSuccess: async (next) => {
      storeWeekStart(next);
      toastWrittenOutcome("success", t("settings.weekStart.saved"));
      // The server words units and days into the answers it caches, so every
      // read is stale. The choice stays on screen until the account is back.
      void invalidateAfterBulkWrite(queryClient);
      await queryClient.invalidateQueries({ queryKey: queryKeys.authMe() });
      setOptimistic(null);
    },
    onError: (err) => {
      setOptimistic(null);
      showErrorToast(
        localizedApiError(err, t, "settings.weekStart.saveError"),
        {
          cause: err,
        },
      );
    },
  });

  function handleSelect(next: WeekStartPreference) {
    if (next === value || mutation.isPending || !isAuthenticated) return;
    setOptimistic(next);
    mutation.mutate(next);
  }

  return (
    <SettingRow
      label={t("settings.weekStart.title")}
      labelFor={id}
      trailing={
        <RowValueSelect
          id={id}
          data-testid="settings-week-start-select"
          value={value}
          disabled={!isAuthenticated || mutation.isPending}
          onChange={(e) => handleSelect(e.target.value as WeekStartPreference)}
        >
          {WEEK_START_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.day === null
                ? t("settings.weekStart.auto")
                : weekdayName(locale, opt.day, "long")}
            </option>
          ))}
        </RowValueSelect>
      }
    />
  );
}
