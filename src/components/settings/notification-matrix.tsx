"use client";

/**
 * Every notification kind against every delivery channel, as the last group
 * of Settings > Notifications (`#per-channel`).
 *
 * It was a page of its own (`/notifications`) until 1.50, linked from here
 * under the same name and bell, so one place answered "notifications" twice.
 * The old address forwards here (next.config.ts).
 *
 * It answers one question, which channel a kind reaches, so a row is a name
 * and its switches; what a kind is says its card above or, on a phone, the
 * sheet. The kinds an alert card owns (`CARD_OWNED_EVENTS`) are left out:
 * that card holds their channel switches, and a kind is switched in one
 * place. The rest is sorted under the page's own two headings, reminders and
 * alerts.
 *
 * Wide screens get the table; a phone gets one row per kind naming the
 * channels it reaches, and a tap opens that kind's switches in a sheet. The
 * group is absent while no channel exists: the alerts group above already
 * says where a channel is added, and a matrix without columns says nothing.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Grid3x3 } from "lucide-react";

import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { SectionHeading } from "@/components/ui/section-heading";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { SwitchRow } from "@/components/ui/switch-row";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { preferenceCellEnabled } from "@/lib/notifications/event-default-rule";
import {
  eventDescriptionTranslationKey,
  eventTranslationKey,
} from "@/lib/notifications/event-labels";
import { queryKeys } from "@/lib/query-keys";

interface ChannelInfo {
  id: string;
  type: string;
  label: string;
  enabled: boolean;
  globallyEnabled: boolean;
}

interface PreferencesData {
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

/** The kinds whose card in the alerts group holds their channel switches. */
export const CARD_OWNED_EVENTS: readonly string[] = [
  "SECURITY_ALERT",
  "MEASUREMENT_ANOMALY",
  "SYNC_STALLED",
];

/** Kinds that remind of something the person set up or keeps. */
const REMINDER_EVENTS = new Set([
  "MEDICATION_REMINDER",
  "MOOD_REMINDER",
  "CYCLE_PERIOD_SOON",
  "CYCLE_PERIOD_CONFIRM",
  "CYCLE_FERTILE_SOON",
  "TRYING_TO_CONCEIVE",
  "COACH_NUDGE",
  "MEDICATION_LOW_STOCK",
  "MEASUREMENT_REMINDER",
  "DAILY_BRIEFING",
]);

interface KindGroup {
  key: "reminders" | "alerts";
  titleKey: string;
  eventTypes: string[];
}

/** The kinds the matrix shows, under the page's two headings; empty groups drop. */
export function groupMatrixKinds(eventTypes: string[]): KindGroup[] {
  const shown = eventTypes.filter((e) => !CARD_OWNED_EVENTS.includes(e));
  const groups: KindGroup[] = [
    {
      key: "reminders",
      titleKey: "settings.sections.notifications.remindersHeading",
      eventTypes: shown.filter((e) => REMINDER_EVENTS.has(e)),
    },
    {
      key: "alerts",
      titleKey: "settings.sections.notifications.alerts.heading",
      eventTypes: shown.filter((e) => !REMINDER_EVENTS.has(e)),
    },
  ];
  return groups.filter((g) => g.eventTypes.length > 0);
}

interface MatrixProps {
  groups: KindGroup[];
  channels: ChannelInfo[];
  isEnabled: (channelId: string, eventType: string) => boolean;
  pending: boolean;
  onToggle: (channelId: string, eventType: string, enabled: boolean) => void;
}

export function NotificationMatrix({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: queryKeys.notificationsPreferences(),
    queryFn: () => apiGet<PreferencesData>("/api/notifications/preferences"),
    enabled: isAuthenticated,
  });

  const toggle = useMutation({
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

  // No row: the server's resolved default for this account, never a copy of
  // the constant table (the mood reminder's follows the reminder card).
  const isEnabled = (channelId: string, eventType: string) =>
    preferenceCellEnabled(data, channelId, eventType);

  const channels = data?.channels ?? [];
  const groups = groupMatrixKinds(data?.eventTypes ?? []);
  const active = channels.filter((ch) => ch.globallyEnabled);
  const ready = !isLoading && !isError && active.length > 0;

  // The group renders after its data, so the browser's own jump to
  // `#per-channel` (the old address forwards here) finds nothing yet.
  useEffect(() => {
    if (ready && window.location.hash === "#per-channel") {
      document.getElementById("per-channel")?.scrollIntoView();
    }
  }, [ready]);

  if (!isAuthenticated) return null;
  if (!isLoading && !isError && active.length === 0) return null;

  const heading = (
    <SectionHeading
      icon={Grid3x3}
      title={t("settings.sections.notifications.matrixLink")}
    />
  );

  return (
    <section
      id="per-channel"
      data-slot="notification-matrix"
      className="scroll-mt-28 space-y-4"
    >
      {heading}
      {isLoading ? (
        <div
          data-slot="notifications-loading"
          className="bg-card border-border overflow-hidden rounded-xl border"
        >
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="border-border flex items-center justify-between gap-4 border-b p-4 last:border-b-0"
            >
              <Skeleton className="h-4 w-40 rounded" />
              <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <QueryErrorRow
          error={error}
          message={t("notifications.loadError")}
          onRetry={() => void refetch()}
        />
      ) : (
        <>
          <MatrixTable
            groups={groups}
            channels={active}
            isEnabled={isEnabled}
            pending={toggle.isPending}
            onToggle={(channelId, eventType, enabled) =>
              toggle.mutate({ channelId, eventType, enabled })
            }
          />

          <PhoneKinds
            groups={groups}
            channels={active}
            isEnabled={isEnabled}
            pending={toggle.isPending}
            onToggle={(channelId, eventType, enabled) =>
              toggle.mutate({ channelId, eventType, enabled })
            }
          />

          {channels.some((ch) => !ch.globallyEnabled) && (
            <div className="flex items-start gap-2 text-sm">
              <AlertCircle className="text-muted-foreground mt-0.5 h-4 w-4 shrink-0" />
              <p className="text-muted-foreground">
                {t("notifications.someChannelsGloballyDisabled")}
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** On a wide screen: every kind a row, every channel a column. */
function MatrixTable({
  groups,
  channels,
  isEnabled,
  pending,
  onToggle,
}: MatrixProps) {
  const { t } = useTranslations();
  return (
    <div className="bg-card border-border hidden overflow-hidden rounded-xl border md:block">
      <table className="w-full">
        <thead>
          <tr className="border-border border-b">
            <th className="text-muted-foreground px-4 py-3 text-left text-xs font-medium">
              {t("notifications.eventColumn")}
            </th>
            {channels.map((ch) => (
              <th
                key={ch.id}
                className="px-4 py-3 text-center text-xs font-medium"
              >
                <span className="text-muted-foreground">{ch.label}</span>
                {!ch.enabled && (
                  <span className="text-muted-foreground block text-xs">
                    {t("notifications.channelDisabled")}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.key} data-group={group.key}>
            <tr className="border-border border-b">
              <th
                scope="colgroup"
                colSpan={channels.length + 1}
                className="px-4 pt-4 pb-2 text-left text-sm font-medium"
              >
                {t(group.titleKey)}
              </th>
            </tr>
            {group.eventTypes.map((eventType) => {
              const name = t(eventTranslationKey(eventType));
              return (
                <tr
                  key={eventType}
                  className="border-border border-b last:border-b-0"
                >
                  <td className="px-4 py-3 text-sm">{name}</td>
                  {channels.map((ch) => {
                    const disabled = !ch.enabled;
                    return (
                      <td key={ch.id} className="px-4 py-3 text-center">
                        <Switch
                          aria-label={`${name} - ${ch.label}`}
                          checked={isEnabled(ch.id, eventType) && !disabled}
                          disabled={disabled || pending}
                          onCheckedChange={(checked: boolean) =>
                            onToggle(ch.id, eventType, checked)
                          }
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/**
 * On a phone: one row per kind, naming the channels it reaches; a tap opens
 * the kind's switches in a sheet. The table needs a wider screen.
 */
function PhoneKinds({
  groups,
  channels,
  isEnabled,
  pending,
  onToggle,
}: MatrixProps) {
  const { t } = useTranslations();
  const [openEvent, setOpenEvent] = useState<string | null>(null);
  return (
    <>
      {groups.map((group) => (
        <div key={group.key} className="space-y-2 md:hidden">
          <h3 className="text-sm font-medium">{t(group.titleKey)}</h3>
          <ListGroup data-slot="notifications-kinds" data-group={group.key}>
            {group.eventTypes.map((eventType) => {
              const on = channels.filter(
                (ch) => ch.enabled && isEnabled(ch.id, eventType),
              );
              return (
                <ListItem
                  key={eventType}
                  data-event-type={eventType}
                  onSelect={() => setOpenEvent(eventType)}
                  title={t(eventTranslationKey(eventType))}
                  meta={
                    on.length > 0
                      ? on.map((ch) => ch.label).join(", ")
                      : t("common.status.off")
                  }
                />
              );
            })}
          </ListGroup>
        </div>
      ))}
      <ResponsiveSheet
        open={openEvent !== null}
        onOpenChange={(open) => {
          if (!open) setOpenEvent(null);
        }}
        title={openEvent ? t(eventTranslationKey(openEvent)) : ""}
        description={
          openEvent ? t(eventDescriptionTranslationKey(openEvent)) : undefined
        }
      >
        {openEvent ? (
          <div className="divide-border divide-y">
            {channels.map((ch) => {
              const disabled = !ch.enabled;
              return (
                <SwitchRow
                  key={ch.id}
                  id={`notification-${openEvent}-${ch.id}`}
                  label={ch.label}
                  aria-label={`${t(eventTranslationKey(openEvent))} - ${ch.label}`}
                  description={
                    disabled ? t("notifications.channelDisabled") : undefined
                  }
                  checked={isEnabled(ch.id, openEvent) && !disabled}
                  disabled={disabled || pending}
                  onCheckedChange={(checked: boolean) =>
                    onToggle(ch.id, openEvent, checked)
                  }
                />
              );
            })}
          </div>
        ) : null}
      </ResponsiveSheet>
    </>
  );
}
