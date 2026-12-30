"use client";

/**
 * v1.15.20 — Settings → Notifications opt-out for the proactive Coach
 * nudge (the daily morning job that points the user at /coach
 * when a deterministic trigger fires). Default ON; the toggle writes
 * `notificationPrefs.coach.nudgesEnabled` through the roaming
 * notification-prefs blob so web + iOS share one source of truth.
 *
 * v1.16.5 — per-group toggles (medication / vitals / routine) plus the
 * frequency pref (weekly / biweekly) underneath the master switch. All
 * of it rides the same `coach` sub-object of the prefs blob; the cron
 * resolves it via `resolveCoachNudgePrefs`.
 *
 * Optimistic switches, an auto-clearing status line, and the frequency as a
 * row value.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageCircleHeart } from "lucide-react";

import { Switch } from "@/components/ui/switch";
import { SwitchRow } from "@/components/ui/switch-row";
import { CARD_STATUS_LINE } from "@/components/settings/_card-note";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { cn } from "@/lib/utils";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { useSingleChannelDelivery } from "@/components/settings/notification-channel-prefs";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiFetchRaw, apiGet } from "@/lib/api/api-fetch";
import { readUpdatedAtToken, withBaseToken } from "@/lib/api/optimistic-token";

interface CoachPrefsShape {
  nudgesEnabled: boolean;
  nudgeMedication: boolean;
  nudgeVitals: boolean;
  nudgeRoutine: boolean;
  nudgeFrequency: "weekly" | "biweekly";
  nudgeAiComposed: boolean;
}

interface NotificationPrefsShape {
  coach: CoachPrefsShape;
  // v1.32.22 — optimistic-concurrency token, a sibling key on the
  // resolved prefs response, echoed on every PATCH from this card.
  updatedAt?: string;
}

const COACH_PREF_DEFAULTS: CoachPrefsShape = {
  nudgesEnabled: true,
  nudgeMedication: true,
  nudgeVitals: true,
  nudgeRoutine: true,
  nudgeFrequency: "weekly",
  nudgeAiComposed: false,
};

const GROUP_FIELDS = [
  "nudgeMedication",
  "nudgeVitals",
  "nudgeRoutine",
] as const;
type GroupField = (typeof GROUP_FIELDS)[number];

const GROUP_I18N: Record<GroupField, { label: string }> = {
  nudgeMedication: { label: "notifications.coachNudge.groupMedication" },
  nudgeVitals: { label: "notifications.coachNudge.groupVitals" },
  nudgeRoutine: { label: "notifications.coachNudge.groupRoutine" },
};

/** The groups shown. Of doses the Coach speaks only with the module on. */
const groupsFor = (medicationsOn: boolean) =>
  GROUP_FIELDS.filter((field) => field !== "nudgeMedication" || medicationsOn);

export function CoachNudgeCard({
  isAuthenticated,
  medicationsOn,
}: {
  isAuthenticated: boolean;
  medicationsOn: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [optimistic, setOptimistic] = useState<Partial<CoachPrefsShape>>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgType, setMsgType] = useState<"success" | "error" | null>(null);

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

  const resolved: CoachPrefsShape = {
    ...COACH_PREF_DEFAULTS,
    ...(prefs?.coach ?? {}),
    ...optimistic,
  };
  const enabled = resolved.nudgesEnabled;
  const delivery = useSingleChannelDelivery("COACH_NUDGE", isAuthenticated);

  /**
   * One PATCH path for every knob on the card. `toast` is the success line of
   * the master toggle; the sub-prefs pass null, their control shows it.
   */
  async function patchCoach(
    partial: Partial<CoachPrefsShape>,
    toast: string | null,
  ) {
    setOptimistic((prev) => ({ ...prev, ...partial }));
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
    try {
      // A request that never reaches the server (offline, a dropped
      // connection) is a failed save like any other, not a stuck one: it
      // falls through to the error branch, and `finally` lowers the flag.
      const res = await apiFetchRaw("/api/auth/me/notification-prefs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          withBaseToken(
            { coach: partial },
            readUpdatedAtToken(queryClient, queryKeys.authNotificationPrefs()),
          ),
        ),
      }).catch(() => null);

      if (res?.ok) {
        if (toast) {
          setMsg(toast);
          setMsgType("success");
          scheduleClear();
        }
        await queryClient.invalidateQueries({
          queryKey: queryKeys.authNotificationPrefs(),
        });
        setOptimistic({});
      } else if (res?.status === 409) {
        // The prefs advanced since they were loaded. Revert the optimistic knob
        // and refetch (the active query reseeds a fresh token), then nudge — the
        // change did not persist, so ask the user to re-apply it.
        setOptimistic({});
        await queryClient.invalidateQueries({
          queryKey: queryKeys.authNotificationPrefs(),
        });
        setMsg(t("common.conflictReloaded"));
        setMsgType("error");
        scheduleClear();
      } else {
        setOptimistic({});
        setMsg(t("notifications.coachNudge.saveError"));
        setMsgType("error");
        scheduleClear();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(next: boolean) {
    await patchCoach(
      { nudgesEnabled: next },
      next
        ? t("notifications.coachNudge.enabledToast")
        : t("notifications.coachNudge.disabledToast"),
    );
  }

  return (
    <SettingsCard
      as="section"
      flush
      id="coach-nudge"
      className="scroll-mt-28"
      aria-labelledby="settings-coach-nudge-title"
      data-testid="settings-coach-nudge-card"
    >
      <SettingsCardHeader
        rows
        icon={MessageCircleHeart}
        title={t("notifications.coachNudge.title")}
        titleId="settings-coach-nudge-title"
        status={
          <Switch
            checked={enabled && !delivery.silent}
            onCheckedChange={(next: boolean) =>
              delivery.change(next, enabled, handleToggle)
            }
            disabled={!isAuthenticated || saving}
            aria-label={t("notifications.coachNudge.toggleAria")}
          />
        }
      />
      {enabled && !delivery.silent && (
        <SettingRows>
          {groupsFor(medicationsOn).map((field) => (
            <SwitchRow
              key={field}
              label={t(GROUP_I18N[field].label)}
              data-testid={`coach-nudge-group-${field}`}
              checked={resolved[field]}
              onCheckedChange={(next) => patchCoach({ [field]: next }, null)}
              disabled={!isAuthenticated || saving}
            />
          ))}
          <SettingRow
            label={t("notifications.coachNudge.frequencyLabel")}
            labelFor="coach-nudge-frequency"
            trailing={
              <RowValueSelect
                id="coach-nudge-frequency"
                value={resolved.nudgeFrequency}
                disabled={!isAuthenticated || saving}
                onChange={(e) =>
                  patchCoach(
                    {
                      nudgeFrequency: e.target.value as "weekly" | "biweekly",
                    },
                    null,
                  )
                }
                aria-label={t("notifications.coachNudge.frequencyAria")}
              >
                <option value="weekly">
                  {t("notifications.coachNudge.frequencyWeekly")}
                </option>
                <option value="biweekly">
                  {t("notifications.coachNudge.frequencyBiweekly")}
                </option>
              </RowValueSelect>
            }
          />
          {/* Opt-in for AI-composed nudge copy. Off by default: the
              deterministic template is the baseline and the fail-closed
              fallback; this only lets the model phrase the nudge when a
              provider is healthy. */}
          <SwitchRow
            label={t("notifications.coachNudge.aiComposedLabel")}
            checked={resolved.nudgeAiComposed}
            onCheckedChange={(next) =>
              patchCoach({ nudgeAiComposed: next }, null)
            }
            disabled={!isAuthenticated || saving}
            aria-label={t("notifications.coachNudge.aiComposedAria")}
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
