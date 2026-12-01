"use client";

/**
 * Which channel each remaining notification kind reaches, as the last group
 * of Settings > Notifications (`#per-channel`).
 *
 * It was a page of its own (`/notifications`) until 1.50, linked from here
 * under the same name and bell, so one place answered "notifications" twice.
 * The old address forwards here (next.config.ts).
 *
 * A kind is switched in one place: a kind with its own card above
 * (`CARD_OWNED_EVENTS`) carries its channel switches in that card and is left
 * out here. The rest is sorted under the page's own two headings, reminders
 * and alerts, by name only; what a kind is says the sheet on a phone.
 *
 * One channel: a plain list, a kind and its switch, with no channel column.
 * Several: a table on a wide screen; on a phone one row per kind naming the
 * channels it reaches, and a tap opens that kind's switches in a sheet. The
 * group is absent while no channel exists: the alerts group above already
 * says where a channel is added.
 */
import { useEffect, useState } from "react";
import { AlertCircle, Grid3x3 } from "lucide-react";

import {
  CARD_OWNED_EVENTS,
  ChannelSwitchRows,
  shownChannels,
  useChannelToggle,
  useNotificationPreferences,
  type ChannelInfo,
} from "@/components/settings/notification-channel-prefs";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { SectionHeading } from "@/components/ui/section-heading";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { SwitchRow } from "@/components/ui/switch-row";
import { useTranslations } from "@/lib/i18n/context";
import { preferenceCellEnabled } from "@/lib/notifications/event-default-rule";
import {
  eventDescriptionTranslationKey,
  eventTranslationKey,
} from "@/lib/notifications/event-labels";

/** Kinds that remind of something the person set up or keeps. */
const REMINDER_EVENTS = new Set([
  "MEDICATION_REMINDER",
  "CYCLE_PERIOD_SOON",
  "CYCLE_PERIOD_CONFIRM",
  "CYCLE_FERTILE_SOON",
  "TRYING_TO_CONCEIVE",
  "DAILY_BRIEFING",
]);

interface KindGroup {
  key: "reminders" | "alerts";
  titleKey: string;
  eventTypes: string[];
}

/** The kinds the group shows, under the page's two headings; empty groups drop. */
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
  const { data, isLoading, isError, error, refetch } =
    useNotificationPreferences(isAuthenticated);
  const toggle = useChannelToggle();

  // No row: the server's resolved default for this account, never a copy of
  // the constant table.
  const isEnabled = (channelId: string, eventType: string) =>
    preferenceCellEnabled(data, channelId, eventType);

  const channels = data?.channels ?? [];
  const groups = groupMatrixKinds(data?.eventTypes ?? []);
  const active = shownChannels(data);
  const ready = !isLoading && !isError && active.length > 0;

  // The group renders after its data, so the browser's own jump to
  // `#per-channel` (the old address forwards here) finds nothing yet.
  useEffect(() => {
    if (ready && window.location.hash === "#per-channel") {
      document.getElementById("per-channel")?.scrollIntoView();
    }
  }, [ready]);

  if (!isAuthenticated) return null;
  if (!isLoading && !isError && (active.length === 0 || groups.length === 0))
    return null;

  const props: MatrixProps = {
    groups,
    channels: active,
    isEnabled,
    pending: toggle.isPending,
    onToggle: (channelId, eventType, enabled) =>
      toggle.mutate({ channelId, eventType, enabled }),
  };

  return (
    <section
      id="per-channel"
      data-slot="notification-matrix"
      className="scroll-mt-28 space-y-4"
    >
      <SectionHeading
        icon={Grid3x3}
        title={t("settings.sections.notifications.matrixLink")}
      />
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
          {active.length === 1 ? (
            <SingleChannelList {...props} />
          ) : (
            <>
              <MatrixTable {...props} />
              <PhoneKinds {...props} />
            </>
          )}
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

/** One channel: each kind and its switch, at every width. */
function SingleChannelList({
  groups,
  channels,
  isEnabled,
  pending,
  onToggle,
}: MatrixProps) {
  const { t } = useTranslations();
  const ch = channels[0];
  return (
    <>
      {groups.map((group) => (
        <div key={group.key} className="space-y-2">
          <h3 className="text-sm font-medium">{t(group.titleKey)}</h3>
          <ListGroup data-slot="notifications-kinds" data-group={group.key}>
            {group.eventTypes.map((eventType) => {
              const name = t(eventTranslationKey(eventType));
              return (
                <li key={eventType} data-event-type={eventType}>
                  <SwitchRow
                    className="px-4 py-3"
                    id={`notification-${eventType}-${ch.id}`}
                    label={name}
                    aria-label={`${name} - ${ch.label}`}
                    checked={isEnabled(ch.id, eventType) && ch.enabled}
                    disabled={!ch.enabled || pending}
                    onCheckedChange={(checked: boolean) =>
                      onToggle(ch.id, eventType, checked)
                    }
                  />
                </li>
              );
            })}
          </ListGroup>
        </div>
      ))}
    </>
  );
}

/** Several channels on a wide screen: every kind a row, every channel a column. */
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
 * Several channels on a phone: one row per kind, naming the channels it
 * reaches; a tap opens the kind's switches in a sheet.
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
          <ChannelSwitchRows
            eventType={openEvent}
            channels={channels}
            isEnabled={isEnabled}
            pending={pending}
            onToggle={onToggle}
          />
        ) : null}
      </ResponsiveSheet>
    </>
  );
}
