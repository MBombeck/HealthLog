"use client";

/**
 * v1.18.7 — Settings → Vorsorge.
 *
 * The preventive-care reminders customise surface (list view, order,
 * individual reminders) was a standalone `ModuleSettingsFrame` page at
 * `/settings/vorsorge`; it now renders as a first-class Settings section.
 * The shell supplies the page chrome (left nav, heading, subtitle) so this
 * body is the preventive-care cards only. Preventive-care reminders are not
 * a toggleable module, so this entry carries no `moduleGate` (always shown).
 *
 * v1.44 — order and view only. The reminder switches moved to Settings >
 * Notifications, the screening hints to Health profile > Medical history
 * beside the life circumstances they come from.
 *
 * The wrench on Check-ups opens this page, so the way to those
 * switches, to the screening hints and to the care calendar stands here as
 * rows, in the groups of "Seite anpassen". They used to be a row of outline
 * buttons under the page's view switch, which read as a second level of tabs.
 */

import { useContextLinks } from "@/components/layout/context-links";
import { VorsorgeSettings } from "@/components/measurement-reminders/vorsorge-settings";
import { ListItem } from "@/components/ui/list-row";
import { PageCustomizeGroup } from "@/components/ui/page-customize";
import { useTranslations } from "@/lib/i18n/context";

/** A reminder switch is a reminder; the hints and the calendar are data. */
const REMINDER_SURFACE = "settings:notifications#vorsorge-reminders";

export function VorsorgeSection() {
  const { t } = useTranslations();
  const links = useContextLinks("/care");
  const reminders = links.filter((link) => link.surface === REMINDER_SURFACE);
  const data = links.filter((link) => link.surface !== REMINDER_SURFACE);
  const row = (link: (typeof links)[number]) => (
    <ListItem
      key={link.surface}
      data-surface={link.surface}
      title={t(link.labelKey)}
      href={link.href}
    />
  );

  return (
    <div className="space-y-4">
      <VorsorgeSettings />
      {reminders.length > 0 ? (
        <PageCustomizeGroup group="reminders">
          {reminders.map(row)}
        </PageCustomizeGroup>
      ) : null}
      {data.length > 0 ? (
        <PageCustomizeGroup group="data">{data.map(row)}</PageCustomizeGroup>
      ) : null}
    </div>
  );
}
