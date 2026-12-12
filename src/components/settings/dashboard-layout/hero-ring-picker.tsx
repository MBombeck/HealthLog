"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { chosenHeroRings, HERO_RING_COUNT } from "@/lib/dashboard/hero-rings";
import type { DashboardLayout, HeroRingId } from "@/lib/dashboard-layout";
import { useTranslations } from "@/lib/i18n/context";
import { useDailyMorning } from "@/lib/queries/use-daily-morning";

import { HERO_RING_LABEL_KEYS } from "./layout-model";
import type { DashboardLayoutDraft } from "./use-dashboard-layout-draft";

/**
 * Which three rings the start page's score row shows: one row per ring the
 * server offers (`DailyMorning.heroRings.choices`, the rings with a value
 * and the chosen ones), a check per row, nothing else. Three are always
 * chosen, so with three checked the others wait; the card saves only a
 * choice of three, into the layout's `heroRingOrder` and
 * `selectedScoreRings`. Sister of `HeroSettingsFieldset` (rows of the same
 * card).
 */
export function HeroRingPicker({
  layout,
  draft,
}: {
  layout: DashboardLayout;
  draft: DashboardLayoutDraft;
}) {
  const { t } = useTranslations();
  const morning = useDailyMorning();
  const resolved = morning.data?.heroRings;
  if (!resolved) return null;
  // The draft's three (the first three of its order), or the picks so far.
  const chosen =
    draft.heroRingsPending ?? chosenHeroRings(layout.heroRingOrder ?? []);
  const full = chosen.length >= HERO_RING_COUNT;
  const toggle = (id: HeroRingId, on: boolean) =>
    draft.setHeroRings(
      on ? [...chosen, id] : chosen.filter((ring) => ring !== id),
    );
  return (
    <fieldset data-slot="hero-ring-picker" className="min-w-0 space-y-3">
      {/* Labelled like the widget list's column header below it. */}
      <legend className="text-muted-foreground text-xs font-medium">
        {t("dashboard.heroRingsTitle")}
      </legend>
      <SettingRows>
        {resolved.choices.map((id) => {
          const checked = chosen.includes(id);
          const inputId = `hero-ring-${id}`;
          return (
            <SettingRow
              key={id}
              data-ring={id}
              label={t(HERO_RING_LABEL_KEYS[id])}
              labelFor={inputId}
              trailing={
                <Checkbox
                  id={inputId}
                  checked={checked}
                  disabled={draft.saveMutation.isPending || (!checked && full)}
                  onCheckedChange={(value) => toggle(id, value === true)}
                />
              }
            />
          );
        })}
      </SettingRows>
    </fieldset>
  );
}
