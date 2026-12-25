"use client";

import { Bell, Siren, Smartphone } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { useMounted } from "@/hooks/use-mounted";
import { useTranslations } from "@/lib/i18n/context";
import { isSurfaceVisible } from "@/lib/modules/surface";
import { PageFoot } from "@/components/layout/page-foot";
import { CoachNudgeCard } from "@/components/settings/coach-nudge-card";
import { DoseSnoozeRow } from "@/components/settings/dose-snooze-card";
import {
  AlertsNoChannelNote,
  CHANNELS_HREF,
  EventSwitchRow,
} from "@/components/settings/event-switch-card";
import { LowStockCard } from "@/components/settings/low-stock-card";
import { SectionHeading } from "@/components/ui/section-heading";
import { NotificationMatrix } from "@/components/settings/notification-matrix";
import { NotificationPreferencesLoadError } from "@/components/settings/notification-channel-prefs";
import { MoodReminderRows } from "@/components/settings/mood-reminder-card";
import { NotificationContentCard } from "@/components/settings/notification-content-card";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardWithNote } from "@/components/settings/_card-note";
import { VorsorgeReminderSwitchesCard } from "@/components/measurement-reminders/vorsorge-settings";
import { SettingLinkRow } from "@/components/ui/setting-link-row";
import { SettingRows } from "@/components/ui/setting-row";

/**
 * `<NotificationsSection>` — Settings → Notifications ("Benachrichtigungen").
 *
 * The one home for every reminder kind. A reminder whose settings belong to
 * one place is set here; a reminder that is set where its subject lives (a
 * medication's dose times on the medication) gets a link row here, so
 * nothing has to be found by luck. Which channel a kind reaches is the
 * per-channel group at the foot, and only there; the cycle reminders, which
 * have no settings of their own, are switched only there.
 *
 * A single switch or value is a row of a shared card; a kind with settings
 * that depend on its switch keeps a card with that switch in the header.
 * Each is shown only while its module is on, read from the resolved
 * `useAuth().user.modules` map and failing open, so a stale `/me` payload
 * never blanks a card.
 *
 * v1.18.0 — the separate "Erinnerungen" hub is gone; `/settings/reminders`
 * redirects here. v1.25.7 — the delivery channels live under Integrations
 * (they are delivery providers); `/settings/channels` redirects there and this
 * page links to them. v1.44 — the Coach nudges came back from Settings > Coach
 * and the checkup reminder switches from the checkups arrangement page; both
 * old places link here (`/settings/coach#coach-nudge` forwards). The
 * per-channel matrix moved in from `/notifications`, which forwards to
 * `#per-channel`.
 */
export function NotificationsSection() {
  const { isAuthenticated, user } = useAuth();
  const { t } = useTranslations();
  // The Coach gate reads the surface map like the Coach section does, after
  // hydration, so the server render and the first client paint agree.
  const mounted = useMounted();

  const moodEnabled = user?.modules?.mood !== false;
  const medsEnabled = user?.modules?.medications !== false;
  const coachEnabled =
    !mounted || isSurfaceVisible("settings:coach", user?.modules);

  return (
    <div className="space-y-10">
      {/* Every card below reads the same preferences; a failed read is
          said here, once, not on each card. */}
      <NotificationPreferencesLoadError isAuthenticated={isAuthenticated} />

      {/* Group 1 — Reminders ("what you receive"). The checkup reminders are
          not a module and always show, so the group always has content. */}
      <section className="space-y-3">
        <SectionHeading
          icon={Bell}
          title={t("settings.sections.notifications.remindersHeading")}
        />
        <div className="space-y-4">
          {moodEnabled || medsEnabled ? (
            <SettingsCard flush data-slot="notifications-reminder-rows">
              <SettingRows>
                {moodEnabled ? (
                  <MoodReminderRows isAuthenticated={isAuthenticated} />
                ) : null}
                {medsEnabled ? (
                  <DoseSnoozeRow isAuthenticated={isAuthenticated} />
                ) : null}
                {/* Set where its subject lives: the row says where, nothing
                    here writes. */}
                {medsEnabled ? (
                  <SettingLinkRow
                    id="other-reminders"
                    data-slot="notifications-elsewhere"
                    className="scroll-mt-28"
                    href="/medications"
                    label={t(
                      "settings.sections.notifications.elsewhere.doses.title",
                    )}
                  />
                ) : null}
              </SettingRows>
            </SettingsCard>
          ) : null}

          {medsEnabled ? (
            <LowStockCard isAuthenticated={isAuthenticated} />
          ) : null}

          {coachEnabled ? (
            <CoachNudgeCard
              isAuthenticated={isAuthenticated}
              medicationsOn={medsEnabled}
            />
          ) : null}

          <VorsorgeReminderSwitchesCard />
        </div>
      </section>

      {/* Group 2 — Alerts: what the app tells you about on its own, not a
          reminder you set. Each row is one switch for every channel at
          once. The rows stay visible before any channel exists, so a kind
          that is off by default can be found at all. */}
      <section className="space-y-3">
        <SectionHeading
          icon={Siren}
          title={t("settings.sections.notifications.alerts.heading")}
        />
        <SettingsCardWithNote>
          <SettingsCard flush data-slot="notifications-alert-rows">
            <SettingRows>
              <EventSwitchRow
                eventType="SECURITY_ALERT"
                anchor="security-alerts"
                isAuthenticated={isAuthenticated}
              />
              <EventSwitchRow
                eventType="MEASUREMENT_ANOMALY"
                anchor="lasting-change"
                isAuthenticated={isAuthenticated}
              />
              <EventSwitchRow
                eventType="SYNC_STALLED"
                anchor="sync-stalled"
                isAuthenticated={isAuthenticated}
              />
            </SettingRows>
          </SettingsCard>
          <AlertsNoChannelNote isAuthenticated={isAuthenticated} />
        </SettingsCardWithNote>
      </section>

      {/* Group 3 — How notifications look on the phone. Not module-gated:
          it applies to every notification the account receives. */}
      <section className="space-y-3">
        <SectionHeading
          icon={Smartphone}
          title={t("settings.sections.notifications.displayHeading")}
        />
        <div id="notification-content" className="scroll-mt-28">
          <NotificationContentCard isAuthenticated={isAuthenticated} />
        </div>
      </section>

      {/* Group 4 — which channel each kind reaches. Absent until a channel
          exists; the note under the alerts card says where one is added. */}
      <NotificationMatrix isAuthenticated={isAuthenticated} />

      {/* The way to the delivery channels, at the END of the page: a screen
          that opens with a way off it never says what it is for. */}
      <PageFoot
        links={[
          {
            href: CHANNELS_HREF,
            label: t("settings.sections.notifications.channelsLink"),
            slot: "notifications-crosslinks",
          },
        ]}
      />
    </div>
  );
}
