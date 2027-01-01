"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { CARD_STATUS_LINE } from "@/components/settings/_card-note";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { cn } from "@/lib/utils";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiFetchRaw, apiGet } from "@/lib/api/api-fetch";
import { readUpdatedAtToken, withBaseToken } from "@/lib/api/optimistic-token";

interface NotificationPrefsShape {
  content?: { detail: "generic" | "detailed" };
  updatedAt?: string;
}

/**
 * Settings → Notifications: whether the morning notification carries the score.
 *
 * Off (the default) its title is "Your morning briefing"; on it is the score.
 * No other notification reads the setting: a dose reminder names its
 * medication and dose either way. Stored as `notificationPrefs.content.detail` through
 * the same PATCH the iOS app uses, with the optimistic-concurrency token, so
 * a stale web write cannot revert a sibling category.
 */
export function NotificationContentCard({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgType, setMsgType] = useState<"success" | "error" | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
    };
  }, []);

  function scheduleClear() {
    if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => {
      clearTimerRef.current = null;
      setMsg(null);
      setMsgType(null);
    }, 3000);
  }

  const { data: prefs } = useQuery({
    queryKey: queryKeys.authNotificationPrefs(),
    queryFn: async () =>
      apiGet<NotificationPrefsShape>("/api/auth/me/notification-prefs"),
    enabled: isAuthenticated,
  });

  const detailed = optimistic ?? prefs?.content?.detail === "detailed";

  async function handleToggle(next: boolean) {
    setOptimistic(next);
    setSaving(true);
    setMsg(null);
    setMsgType(null);

    try {
      // A request that never reaches the server (offline, a dropped
      // connection) is a failed save like any other, not a stuck one: it
      // falls through to the error branch, and `finally` lowers the flag.
      const res = await apiFetchRaw("/api/auth/me/notification-prefs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          withBaseToken(
            { content: { detail: next ? "detailed" : "generic" } },
            readUpdatedAtToken(queryClient, queryKeys.authNotificationPrefs()),
          ),
        ),
      }).catch(() => null);

      await queryClient.invalidateQueries({
        queryKey: queryKeys.authNotificationPrefs(),
      });
      setOptimistic(null);
      if (res?.ok) {
        setMsg(
          next
            ? t("notifications.content.detailedToast")
            : t("notifications.content.genericToast"),
        );
        setMsgType("success");
      } else if (res?.status === 409) {
        setMsg(t("common.conflictReloaded"));
        setMsgType("error");
      } else {
        setMsg(t("common.saveFailed"));
        setMsgType("error");
      }
      scheduleClear();
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsCard
      as="section"
      flush
      aria-label={t("notifications.content.title")}
    >
      <SettingRows>
        <SwitchRow
          label={t("notifications.content.title")}
          description={t("notifications.content.description")}
          checked={detailed}
          onCheckedChange={handleToggle}
          disabled={!isAuthenticated || saving}
        />
      </SettingRows>
      {msg && (
        <p
          role="status"
          aria-live="polite"
          className={cn(
            CARD_STATUS_LINE,
            "border-border/70 border-t",
            msgType === "error" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {msg}
        </p>
      )}
    </SettingsCard>
  );
}
