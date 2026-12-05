"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PackageOpen } from "lucide-react";

import { CARD_STATUS_LINE } from "@/components/settings/_card-note";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { useSingleChannelDelivery } from "@/components/settings/notification-channel-prefs";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiFetchRaw, apiGet } from "@/lib/api/api-fetch";
import { readUpdatedAtToken, withBaseToken } from "@/lib/api/optimistic-token";

/**
 * v1.16.11 — medication low-stock alert threshold (Settings →
 * Notifications). The threshold is REMAINING RUNWAY: notify when a
 * tracked medication's supply covers fewer than N days (1–60, default
 * 7); the switch off persists `null` (alert off). Reads the same
 * per-user prefs blob the mood / coach cards use and writes through
 * `PATCH /api/auth/me/notification-prefs`; the value also surfaces on
 * `GET /api/settings/reminder-thresholds` for API consumers, so the
 * save invalidates both keys.
 */

interface NotificationPrefsShape {
  medication: { lowStockRunwayDays: number | null; reorderLeadDays?: number };
  // v1.32.22 — optimistic-concurrency token, a sibling key on the
  // resolved prefs response, echoed on every PATCH from this card.
  updatedAt?: string;
}

const DEFAULT_DAYS = 7;
const MIN_DAYS = 1;
const MAX_DAYS = 60;
// v1.17.0 — reorder lead time. The alert widens its trigger by this lead
// plus one dose-interval so a refill arrives before the last dose.
const DEFAULT_LEAD = 10;
const MIN_LEAD = 0;
const MAX_LEAD = 60;

/** Every whole number of days a row offers, both ends included. */
function dayChoices(min: number, max: number): number[] {
  return Array.from({ length: max - min + 1 }, (_, i) => min + i);
}

export function LowStockCard({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [optimistic, setOptimistic] = useState<number | null | undefined>(
    undefined,
  );
  const [leadOptimistic, setLeadOptimistic] = useState<number | undefined>(
    undefined,
  );
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgType, setMsgType] = useState<"success" | "error" | null>(null);

  // Auto-clear the inline status line 3 s after the mutation settles —
  // the MoodReminderCard pattern, including the unmount / re-toggle
  // timer hygiene.
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
    };
  }, []);

  function scheduleClear() {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current);
    }
    clearTimerRef.current = setTimeout(() => {
      clearTimerRef.current = null;
      setMsg(null);
      setMsgType(null);
    }, 3000);
  }

  const { data: prefs } = useQuery({
    queryKey: queryKeys.authNotificationPrefs(),
    queryFn: async () => {
      return apiGet<NotificationPrefsShape>("/api/auth/me/notification-prefs");
    },
    enabled: isAuthenticated,
  });

  const persisted =
    prefs?.medication?.lowStockRunwayDays === undefined
      ? DEFAULT_DAYS
      : prefs.medication.lowStockRunwayDays;
  const current = optimistic === undefined ? persisted : optimistic;
  const enabled = current !== null;
  // With one channel this switch is the kind's only one on the page.
  const delivery = useSingleChannelDelivery(
    "MEDICATION_LOW_STOCK",
    isAuthenticated,
  );
  const days = current ?? DEFAULT_DAYS;

  const persistedLead =
    prefs?.medication?.reorderLeadDays === undefined
      ? DEFAULT_LEAD
      : prefs.medication.reorderLeadDays;
  const leadDays =
    leadOptimistic === undefined ? persistedLead : leadOptimistic;

  async function patchPrefs(
    body: Record<string, unknown>,
    successMsg: string,
  ): Promise<boolean> {
    setSaving(true);
    setMsg(null);
    setMsgType(null);
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }

    // v1.32.22 — echo the base token so a concurrent notification-prefs
    // write (the iOS client, another web card) 409s instead of reverting a
    // sibling category through the server-side deep-merge.
    let saved = false;
    try {
      // A request that never reaches the server (offline, a dropped
      // connection) is a failed save like any other, not a stuck one: it
      // falls through to the error branch, and `finally` lowers the flag.
      const res = await apiFetchRaw("/api/auth/me/notification-prefs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          withBaseToken(
            body,
            readUpdatedAtToken(queryClient, queryKeys.authNotificationPrefs()),
          ),
        ),
      }).catch(() => null);

      saved = res?.ok === true;
      if (res?.ok) {
        setMsg(successMsg);
        setMsgType("success");
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: queryKeys.authNotificationPrefs(),
          }),
          queryClient.invalidateQueries({
            queryKey: queryKeys.settingsReminderThresholds(),
          }),
        ]);
      } else if (res?.status === 409) {
        // The prefs advanced since they were loaded. Refetch (the active query
        // reseeds a fresh token) and nudge — the caller reverts its optimistic
        // value, so the card snaps back to server truth for a re-apply.
        await queryClient.invalidateQueries({
          queryKey: queryKeys.authNotificationPrefs(),
        });
        setMsg(t("common.conflictReloaded"));
        setMsgType("error");
      } else {
        setMsg(t("notifications.lowStock.saveError"));
        setMsgType("error");
      }
      scheduleClear();
    } finally {
      setSaving(false);
    }
    return saved;
  }

  async function persist(next: number | null, successMsg: string) {
    setOptimistic(next);
    const ok = await patchPrefs(
      { medication: { lowStockRunwayDays: next } },
      successMsg,
    );
    setOptimistic(undefined);
    void ok;
  }

  async function persistLead(next: number, successMsg: string) {
    setLeadOptimistic(next);
    const ok = await patchPrefs(
      { medication: { reorderLeadDays: next } },
      successMsg,
    );
    setLeadOptimistic(undefined);
    void ok;
  }

  async function handleToggle(next: boolean) {
    await persist(
      next ? days : null,
      next
        ? t("notifications.lowStock.enabledToast")
        : t("notifications.lowStock.disabledToast"),
    );
  }

  function chooseDays(next: number) {
    if (next === days) return;
    void persist(next, t("notifications.lowStock.savedToast"));
  }

  function chooseLead(next: number) {
    if (next === leadDays) return;
    void persistLead(next, t("notifications.lowStock.leadSavedToast"));
  }

  return (
    <SettingsCard
      as="section"
      flush
      // `id` is the anchor target of the supply tab's cross-link
      // (`/settings/notifications#low-stock`) — keep it stable.
      id="low-stock"
      aria-labelledby="settings-low-stock-title"
      className="scroll-mt-28"
    >
      <SettingsCardHeader
        rows
        icon={PackageOpen}
        title={t("notifications.lowStock.title")}
        titleId="settings-low-stock-title"
        status={
          <Switch
            checked={enabled && !delivery.silent}
            onCheckedChange={(next: boolean) =>
              delivery.change(next, enabled, handleToggle)
            }
            disabled={!isAuthenticated || saving}
            aria-label={t("notifications.lowStock.toggleAria")}
          />
        }
      />
      {/* Shown only while the alert is on. The lead time has a default (10)
          most people never touch; a single medication can override it on
          its own supply tab. */}
      {enabled && !delivery.silent && (
        <SettingRows>
          <SettingRow
            label={t("notifications.lowStock.daysLabel")}
            labelFor="low-stock-days"
            trailing={
              <RowValueSelect
                id="low-stock-days"
                className="tabular-nums"
                value={days}
                disabled={!isAuthenticated || saving}
                onChange={(e) => chooseDays(Number(e.target.value))}
                aria-label={t("notifications.lowStock.daysAria")}
              >
                {dayChoices(MIN_DAYS, MAX_DAYS).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </RowValueSelect>
            }
          />
          <SettingRow
            label={t("notifications.lowStock.leadLabel")}
            labelFor="low-stock-lead"
            trailing={
              <RowValueSelect
                id="low-stock-lead"
                className="tabular-nums"
                value={leadDays}
                disabled={!isAuthenticated || saving}
                onChange={(e) => chooseLead(Number(e.target.value))}
                aria-label={t("notifications.lowStock.leadAria")}
              >
                {dayChoices(MIN_LEAD, MAX_LEAD).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </RowValueSelect>
            }
          />
        </SettingRows>
      )}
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
