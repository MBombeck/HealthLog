"use client";

/**
 * Which delivery channel a notification kind reaches: the one payload
 * (`GET /api/notifications/preferences`), the one write (`PUT`, one row per
 * kind and channel) and the one row of channel switches, shared by the
 * per-channel group at the foot of Settings > Notifications and by every
 * card that owns a kind.
 *
 * Which channel a kind reaches is chosen in one place, the per-channel group.
 * The cards above it say whether a kind is wanted at all and how; none of
 * them carries channel switches of its own. With a single channel the card's
 * own switch is the kind's only switch (`useSingleChannelDelivery`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { QueryErrorRow } from "@/components/ui/query-error-row";
import { SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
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
 * The kinds whose row in the alerts card writes the channel rows itself: one
 * switch for every channel at once. With a single channel that row already is
 * the channel's switch, so the per-channel group leaves these kinds out then
 * rather than showing the same switch twice.
 */
export const ALERT_ROW_EVENTS: readonly string[] = [
  "SECURITY_ALERT",
  "MEASUREMENT_ANOMALY",
  "SYNC_STALLED",
];

/**
 * The reminder kinds with a switch of their own on a card above the
 * per-channel group. With a single channel that switch is the kind's only
 * switch on the page: the per-channel group leaves these kinds out, and the
 * card's switch reads off while the channel's row for the kind is saved off
 * (`useSingleChannelDelivery`).
 */
export const CARD_SWITCH_EVENTS: readonly string[] = [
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

/**
 * Whether a card's kind reaches the account's only channel. With exactly one
 * channel the card's switch is the kind's one switch on the page, so it has
 * to read off while that channel's row for the kind is saved off, or it says
 * "on" while nothing arrives. `silent` is that case. A stored
 * "off" only: the mood reminder's no-row default follows its card, and the
 * others default on. With several channels the per-channel group shows every
 * kind, and nothing here applies.
 */
export function useSingleChannelDelivery(
  eventType: string,
  isAuthenticated: boolean,
) {
  const prefs = useNotificationPreferences(isAuthenticated);
  const toggle = useChannelToggle();
  const data = prefs.isSuccess ? prefs.data : undefined;
  const channels = shownChannels(data);
  const single = channels.length === 1 ? channels[0] : undefined;
  const silent =
    data !== undefined &&
    single !== undefined &&
    single.enabled &&
    data.eventTypes.includes(eventType) &&
    data.preferences.some(
      (p) =>
        p.channelId === single.id && p.eventType === eventType && !p.enabled,
    );
  return {
    silent,
    /**
     * The card switch's handler: turning it on while silent writes the
     * channel's row back on and, if the card itself was off (`on`), the
     * card's own setting through `write`. Its state is `on && !silent`.
     */
    change: (next: boolean, on: boolean, write: (next: boolean) => unknown) => {
      if (next && silent && single) {
        toggle.mutate({ channelId: single.id, eventType, enabled: true });
      }
      if (next !== on) void write(next);
    },
  };
}

/** One kind's switch per channel, in the per-channel group's sheet on a phone. */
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
    <SettingRows
      // The sheet is the frame: the rows stand on its column.
      className="mx-0 md:mx-0 [&_[data-setting-row]]:px-0 md:[&_[data-setting-row]]:px-0"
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
    </SettingRows>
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
