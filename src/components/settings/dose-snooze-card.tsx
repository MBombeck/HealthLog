"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { CARD_STATUS_LINE } from "@/components/settings/_card-note";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow } from "@/components/ui/setting-row";
import { cn } from "@/lib/utils";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiFetchRaw } from "@/lib/api/api-fetch";
import { readUpdatedAtToken, withBaseToken } from "@/lib/api/optimistic-token";
import { useSnoozePrefsQuery } from "@/lib/queries/use-snooze-minutes";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import {
  DEFAULT_SNOOZE_MINUTES,
  SNOOZE_MINUTE_CHOICES,
} from "@/lib/medications/snooze-length";

/**
 * Settings → Notifications: how long "Remind me later" pushes a dose
 * reminder back. One value per person
 * (`notificationPrefs.medication.snoozeMinutes`, default 30) that the
 * medication card, Telegram's reminder button and the app's notification
 * action all use, so "later" means the same everywhere. Saves on change.
 * A row of the reminders card.
 */
export function DoseSnoozeRow({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  // The stored value, or the default for somebody who never chose one. A
  // failed read is shown as one: the select waits for an answer instead of
  // offering the default as if it were saved.
  const prefs = useSnoozePrefsQuery(isAuthenticated);
  const stored =
    prefs.data?.medication?.snoozeMinutes ?? DEFAULT_SNOOZE_MINUTES;
  const [optimistic, setOptimistic] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const minutes = optimistic ?? stored;
  // A stored length outside the offered list (set by another client) stays
  // selectable instead of silently reading as a different value.
  const choices = (SNOOZE_MINUTE_CHOICES as readonly number[]).includes(minutes)
    ? SNOOZE_MINUTE_CHOICES
    : [...SNOOZE_MINUTE_CHOICES, minutes].sort((a, b) => a - b);

  async function save(next: number) {
    setOptimistic(next);
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetchRaw("/api/auth/me/notification-prefs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          withBaseToken(
            { medication: { snoozeMinutes: next } },
            readUpdatedAtToken(queryClient, queryKeys.authNotificationPrefs()),
          ),
        ),
      }).catch(() => null);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.authNotificationPrefs(),
      });
      if (!res?.ok) {
        setError(
          res?.status === 409
            ? t("common.conflictReloaded")
            : t("settings.sections.notifications.snooze.saveError"),
        );
      }
      setOptimistic(null);
    } finally {
      setSaving(false);
    }
  }

  if (prefs.isError) {
    return (
      <div className="px-4 py-2 md:px-6">
        <QueryErrorRow
          inset
          error={prefs.error}
          onRetry={() => void prefs.refetch()}
        />
      </div>
    );
  }
  return (
    <>
      <SettingRow
        id="dose-snooze"
        className="scroll-mt-28"
        label={t("settings.sections.notifications.snooze.title")}
        labelFor="dose-snooze-minutes"
        trailing={
          <RowValueSelect
            id="dose-snooze-minutes"
            value={minutes}
            disabled={!isAuthenticated || saving || prefs.isPending}
            aria-busy={prefs.isPending || undefined}
            onChange={(e) => void save(Number(e.target.value))}
            data-slot="dose-snooze-minutes"
          >
            {choices.map((m) => (
              <option key={m} value={m}>
                {t("settings.sections.notifications.snooze.option", {
                  minutes: m,
                })}
              </option>
            ))}
          </RowValueSelect>
        }
      />
      {error && (
        <p role="alert" className={cn(CARD_STATUS_LINE, "text-destructive")}>
          {error}
        </p>
      )}
    </>
  );
}
