"use client";

/**
 * Which channel each notification kind reaches, as the last group of
 * Settings > Notifications (`#per-channel`).
 *
 * It was a page of its own (`/notifications`) until 1.50, linked from here
 * under the same name and bell, so one place answered "notifications" twice.
 * The old address forwards here (next.config.ts).
 *
 * Channel choice lives here: with several channels every kind the account
 * is offered has a row, also the ones with a card or a row of their own
 * above, which say only whether the kind is wanted. The kinds are sorted under the
 * page's own two headings, reminders and alerts, by name only; what a kind
 * is says the sheet on a phone.
 *
 * One channel: a plain list, a kind and its switch, with no channel column.
 * The alert kinds and the kinds with a card switch are left out of it: the
 * alert row already is that one channel's switch, and a card switch reads
 * the channel's row for its kind (`useSingleChannelDelivery`), so each kind
 * has one switch on the page. Several: a table per heading on a
 * wide screen; on a phone one row per kind naming the channels it reaches,
 * and a tap opens that kind's switches in a sheet. The group is absent while
 * no channel exists: the note under the alerts card says where one is added.
 */
import { useEffect, useState } from "react";
import { AlertCircle, Grid3x3 } from "lucide-react";

import {
  ALERT_ROW_EVENTS,
  CARD_SWITCH_EVENTS,
  ChannelSwitchRows,
  shownChannels,
  useChannelToggle,
  useNotificationPreferences,
  type ChannelInfo,
} from "@/components/settings/notification-channel-prefs";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { SectionHeading } from "@/components/ui/section-heading";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingRows } from "@/components/ui/setting-row";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { SwitchRow } from "@/components/ui/switch-row";
import { useTranslations } from "@/lib/i18n/context";
import { preferenceCellEnabled } from "@/lib/notifications/event-default-rule";
import {
  eventDescriptionTranslationKey,
  eventTranslationKey,
} from "@/lib/notifications/event-labels";
import { channelCarriesEvent } from "@/lib/notifications/types";

/** Kinds that remind of something the person set up or keeps. */
const REMINDER_EVENTS = new Set([
  "MOOD_REMINDER",
  "MEDICATION_REMINDER",
  "MEDICATION_LOW_STOCK",
  "COACH_NUDGE",
  "MEASUREMENT_REMINDER",
  "CYCLE_PERIOD_SOON",
  "CYCLE_PERIOD_CONFIRM",
  "CYCLE_FERTILE_SOON",
  "DAILY_BRIEFING",
]);

interface KindGroup {
  key: "reminders" | "alerts";
  titleKey: string;
  eventTypes: string[];
}

/**
 * The kinds the group shows, under the page's two headings; empty groups
 * drop. `singleChannel` leaves out the alert kinds and the card-switch
 * kinds, whose own switch is then the one channel's switch.
 */
export function groupMatrixKinds(
  eventTypes: string[],
  singleChannel = false,
): KindGroup[] {
  const shown = singleChannel
    ? eventTypes.filter(
        (e) => !ALERT_ROW_EVENTS.includes(e) && !CARD_SWITCH_EVENTS.includes(e),
      )
    : eventTypes;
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
  const { data, isLoading, isError } =
    useNotificationPreferences(isAuthenticated);
  const toggle = useChannelToggle();

  // No row: the server's resolved default for this account, never a copy of
  // the constant table.
  const isEnabled = (channelId: string, eventType: string) =>
    preferenceCellEnabled(data, channelId, eventType);

  const channels = data?.channels ?? [];
  const active = shownChannels(data);
  // A kind none of the person's channels can carry has nothing to switch.
  const groups = groupMatrixKinds(
    (data?.eventTypes ?? []).filter((eventType) =>
      active.some((ch) => channelCarriesEvent(ch.type, eventType)),
    ),
    active.length === 1,
  );
  const ready = !isLoading && !isError && active.length > 0;

  // The group renders after its data, so the browser's own jump to
  // `#per-channel` (the old address forwards here) finds nothing yet.
  useEffect(() => {
    if (ready && window.location.hash === "#per-channel") {
      document.getElementById("per-channel")?.scrollIntoView();
    }
  }, [ready]);

  // A failed read is said once at the head of the page.
  if (!isAuthenticated || isError) return null;
  if (!isLoading && (active.length === 0 || groups.length === 0)) return null;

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
      className="scroll-mt-28 space-y-3"
    >
      <SectionHeading
        icon={Grid3x3}
        title={t("settings.sections.notifications.matrixLink")}
      />
      {isLoading ? (
        <div
          data-slot="notifications-loading"
          className="bg-card divide-border/70 divide-y overflow-hidden rounded-xl border shadow-sm"
        >
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="flex min-h-14 items-center justify-between gap-4 px-4 py-2 md:px-6"
            >
              <Skeleton className="h-4 w-40 rounded" />
              <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {active.length === 1 ? (
            <SingleChannelList {...props} />
          ) : (
            <>
              <MatrixTable {...props} />
              <PhoneKinds {...props} />
            </>
          )}
          {channels.some((ch) => !ch.globallyEnabled) && (
            <div className="text-muted-foreground flex items-start gap-2 px-4 text-xs md:px-6">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              <p>{t("notifications.someChannelsGloballyDisabled")}</p>
            </div>
          )}
        </div>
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
        <div key={group.key} className="space-y-3">
          <h3 className="text-sm font-medium">{t(group.titleKey)}</h3>
          <SettingsCard
            flush
            data-slot="notifications-kinds"
            data-group={group.key}
          >
            <SettingRows>
              {group.eventTypes.map((eventType) => {
                const name = t(eventTranslationKey(eventType));
                return (
                  <div key={eventType} data-event-type={eventType}>
                    <SwitchRow
                      id={`notification-${eventType}-${ch.id}`}
                      label={name}
                      aria-label={`${name} - ${ch.label}`}
                      checked={isEnabled(ch.id, eventType) && ch.enabled}
                      disabled={!ch.enabled || pending}
                      onCheckedChange={(checked: boolean) =>
                        onToggle(ch.id, eventType, checked)
                      }
                    />
                  </div>
                );
              })}
            </SettingRows>
          </SettingsCard>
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
  // One table per heading, each a card of 56 px rows. The channel columns
  // have one fixed width and end on their right edge, so the switches of
  // both tables stand on the same vertical lines and the last column ends
  // where the switches of the cards above end.
  return (
    <>
      {groups.map((group) => (
        <div
          key={group.key}
          data-group={group.key}
          className="bg-card hidden overflow-hidden rounded-xl border shadow-sm md:block"
        >
          <table className="w-full table-fixed">
            <thead>
              <tr className="border-border/70 h-14 border-b">
                <th scope="col" className="px-6 text-left text-sm font-medium">
                  {t(group.titleKey)}
                </th>
                {channels.map((ch) => (
                  <th
                    key={ch.id}
                    scope="col"
                    className="text-muted-foreground w-28 pl-2 text-right text-xs font-medium last:pr-6"
                  >
                    <span className="block truncate">{ch.label}</span>
                    {!ch.enabled && (
                      <span className="block truncate font-normal">
                        {t("notifications.channelDisabled")}
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {group.eventTypes.map((eventType) => {
                const name = t(eventTranslationKey(eventType));
                return (
                  <tr
                    key={eventType}
                    data-event-type={eventType}
                    className="border-border/70 h-14 border-b last:border-b-0"
                  >
                    <th
                      scope="row"
                      className="px-6 text-left text-sm font-medium"
                    >
                      {name}
                    </th>
                    {channels.map((ch) => {
                      const disabled = !ch.enabled;
                      return (
                        <td
                          key={ch.id}
                          className="pl-2 text-right align-middle leading-none last:pr-6"
                        >
                          {channelCarriesEvent(ch.type, eventType) && (
                            <Switch
                              className="align-middle"
                              aria-label={`${name} - ${ch.label}`}
                              checked={isEnabled(ch.id, eventType) && !disabled}
                              disabled={disabled || pending}
                              onCheckedChange={(checked: boolean) =>
                                onToggle(ch.id, eventType, checked)
                              }
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </>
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
        <div key={group.key} className="space-y-3 md:hidden">
          <h3 className="text-sm font-medium">{t(group.titleKey)}</h3>
          <ListGroup data-slot="notifications-kinds" data-group={group.key}>
            {group.eventTypes.map((eventType) => {
              const on = channels.filter(
                (ch) =>
                  ch.enabled &&
                  channelCarriesEvent(ch.type, eventType) &&
                  isEnabled(ch.id, eventType),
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
            channels={channels.filter((ch) =>
              channelCarriesEvent(ch.type, openEvent),
            )}
            isEnabled={isEnabled}
            pending={pending}
            onToggle={onToggle}
          />
        ) : null}
      </ResponsiveSheet>
    </>
  );
}
