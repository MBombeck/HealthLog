"use client";

/**
 * Which delivery channel a notification kind reaches: the one payload
 * (`GET /api/notifications/preferences`), the one write (`PUT`, one row per
 * kind and channel) and the one row of channel switches, shared by the
 * per-channel group at the foot of Settings > Notifications and by every
 * card that owns a kind.
 *
 * A kind is switched in one place. A kind with its own card on the page
 * (`CARD_OWNED_EVENTS`) carries its channel switches in that card, shown
 * once there is more than one channel, or with one channel while that
 * channel does not deliver the kind; the per-channel group lists only the
 * kinds without a card.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { QueryErrorRow } from "@/components/ui/query-error-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { preferenceCellEnabled } from "@/lib/notifications/event-default-rule";
import { eventTranslationKey } from "@/lib/notifications/event-labels";
import { queryKeys } from "@/lib/query-keys";

export interface ChannelInfo {
  id: string;
  type: string;
  label: string;
  enabled: boolean;
  globallyEnabled: boolean;
}

export interface PreferencesData {
  channels: ChannelInfo[];
  preferences: Array<{
    channelId: string;
    eventType: string;
    enabled: boolean;
  }>;
  eventTypes: string[];
  /**
   * What each event does on a channel with no stored row, resolved by the
   * server for this account with the function the dispatcher uses. Absent on
   * a response cached by a build before the field.
   */
  eventDefaults?: Record<string, boolean>;
}

/**
 * The kinds a card on Settings > Notifications owns: the alert cards, the
 * mood reminder, the low-stock warning, the Coach nudges and the checkup
 * reminders. The per-channel group leaves them out.
 */
export const CARD_OWNED_EVENTS: readonly string[] = [
  "SECURITY_ALERT",
  "MEASUREMENT_ANOMALY",
  "SYNC_STALLED",
  "MOOD_REMINDER",
  "MEDICATION_LOW_STOCK",
  "COACH_NUDGE",
  "MEASUREMENT_REMINDER",
];

/**
 * One toast for every failed preference write on the page: several switches
 * that fail together say so once, not once per switch.
 */
export const PREFERENCE_SAVE_ERROR_TOAST_ID = "notification-preferences-save";

export function useNotificationPreferences(isAuthenticated: boolean) {
  return useQuery({
    queryKey: queryKeys.notificationsPreferences(),
    queryFn: () => apiGet<PreferencesData>("/api/notifications/preferences"),
    enabled: isAuthenticated,
  });
}

/** Channels that can be shown: the operator has not turned their type off. */
export function shownChannels(data: PreferencesData | undefined) {
  return (data?.channels ?? []).filter((ch) => ch.globallyEnabled);
}

/** One kind on one channel, written optimistically. */
export function useChannelToggle() {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  return useMutation({
    // Confirms in place: the switch holds its new position.
    meta: CONFIRMS_INLINE,
    mutationFn: (params: {
      channelId: string;
      eventType: string;
      enabled: boolean;
    }) => apiPut("/api/notifications/preferences", params),
    onMutate: async ({ channelId, eventType, enabled }) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.notificationsPreferences(),
      });
      const prev = queryClient.getQueryData<PreferencesData>(
        queryKeys.notificationsPreferences(),
      );
      if (prev) {
        const exists = prev.preferences.some(
          (p) => p.channelId === channelId && p.eventType === eventType,
        );
        const preferences = exists
          ? prev.preferences.map((p) =>
              p.channelId === channelId && p.eventType === eventType
                ? { ...p, enabled }
                : p,
            )
          : [...prev.preferences, { channelId, eventType, enabled }];
        queryClient.setQueryData<PreferencesData>(
          queryKeys.notificationsPreferences(),
          { ...prev, preferences },
        );
      }
      return { prev };
    },
    onError: (err, _vars, context) => {
      showErrorToast(t("settings.sections.notifications.alerts.saveError"), {
        id: PREFERENCE_SAVE_ERROR_TOAST_ID,
        cause: err,
      });
      if (context?.prev) {
        queryClient.setQueryData(
          queryKeys.notificationsPreferences(),
          context.prev,
        );
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.notificationsPreferences(),
      });
    },
  });
}

/** One kind's switch per channel. The per-channel group's sheet and the cards both draw it. */
export function ChannelSwitchRows({
  eventType,
  channels,
  isEnabled,
  pending,
  onToggle,
}: {
  eventType: string;
  channels: ChannelInfo[];
  isEnabled: (channelId: string, eventType: string) => boolean;
  pending: boolean;
  onToggle: (channelId: string, eventType: string, enabled: boolean) => void;
}) {
  const { t } = useTranslations();
  const name = t(eventTranslationKey(eventType));
  return (
    <div
      className="divide-border divide-y"
      data-slot="channel-switches"
      data-event-type={eventType}
    >
      {channels.map((ch) => {
        const disabled = !ch.enabled;
        return (
          <SwitchRow
            key={ch.id}
            id={`notification-${eventType}-${ch.id}`}
            label={ch.label}
            aria-label={`${name} - ${ch.label}`}
            description={
              disabled ? t("notifications.channelDisabled") : undefined
            }
            checked={isEnabled(ch.id, eventType) && !disabled}
            disabled={disabled || pending}
            onCheckedChange={(checked: boolean) =>
              onToggle(ch.id, eventType, checked)
            }
          />
        );
      })}
    </div>
  );
}

/**
 * A card's channel switches for the kind it owns. Nothing while there is no
 * channel. With one channel the card's own switch is the whole answer as long
 * as that channel delivers the kind; once it does not (a row saved off, or the
 * channel itself switched off) the card's switch alone would say "on" while
 * nothing arrives, so the channel's switch shows, and stays for the visit
 * after it is turned back on rather than vanishing under the finger.
 *
 * `cardWritesRows`: the card's own switch writes these same rows (the alert
 * cards), so with one channel it already is that channel's switch and a
 * second one would say the same thing twice.
 */
export function EventChannelSwitches({
  eventType,
  isAuthenticated,
  cardWritesRows = false,
}: {
  eventType: string;
  isAuthenticated: boolean;
  cardWritesRows?: boolean;
}) {
  const prefs = useNotificationPreferences(isAuthenticated);
  const toggle = useChannelToggle();
  const channels = shownChannels(prefs.data);
  const [held, setHeld] = useState(false);
  const single = channels.length === 1 ? channels[0] : undefined;
  // A stored "off", not a no-row default: the mood reminder's default follows
  // its card, so an unset cell reads off exactly when the card does.
  const singleSilent =
    !cardWritesRows &&
    prefs.isSuccess &&
    single !== undefined &&
    (!single.enabled ||
      prefs.data.preferences.some(
        (p) =>
          p.channelId === single.id && p.eventType === eventType && !p.enabled,
      ));
  if (singleSilent && !held) setHeld(true);
  // A failed read is said once for the page (`NotificationPreferencesLoadError`);
  // the card's own switch waits on the same read.
  if (!prefs.isSuccess || channels.length === 0) return null;
  if (channels.length === 1 && !singleSilent && !held) return null;
  if (!prefs.data.eventTypes.includes(eventType)) return null;
  return (
    <ChannelSwitchRows
      eventType={eventType}
      channels={channels}
      isEnabled={(channelId, type) =>
        preferenceCellEnabled(prefs.data, channelId, type)
      }
      pending={toggle.isPending}
      onToggle={(channelId, type, enabled) =>
        toggle.mutate({ channelId, eventType: type, enabled })
      }
    />
  );
}

/**
 * The one line for a failed preferences read, with Retry, at the head of
 * Settings > Notifications. Every card and the per-channel group read the
 * same payload, so each of them stays quiet and this says it once.
 */
export function NotificationPreferencesLoadError({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const prefs = useNotificationPreferences(isAuthenticated);
  if (!isAuthenticated || !prefs.isError) return null;
  return (
    <QueryErrorRow
      error={prefs.error}
      message={t("notifications.loadError")}
      onRetry={() => void prefs.refetch()}
    />
  );
}
