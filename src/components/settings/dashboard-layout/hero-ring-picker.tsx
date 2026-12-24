"use client";

import { ArrowDown, ArrowUp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { chosenHeroRings } from "@/lib/dashboard/hero-rings";
import type { DashboardLayout, HeroRingId } from "@/lib/dashboard-layout";
import { useTranslations } from "@/lib/i18n/context";
import { useDailyMorning } from "@/lib/queries/use-daily-morning";

import { HERO_RING_LABEL_KEYS } from "./layout-model";
import type { DashboardLayoutDraft } from "./use-dashboard-layout-draft";

/**
 * Which rings the start page's score row shows, and in what order: one row
 * per ring the server offers (`DailyMorning.heroRings.choices`, the rings
 * with a value, the chosen ones and the cycle ring while it is tracked), a
 * check per row, no limit. The chosen rings lead in their order, each with
 * the up and down arrows of the widget list below, the others follow. At
 * least one stays chosen; the card saves the choice into the layout's
 * `heroRingOrder` and `selectedScoreRings`. Sister of `HeroSettingsFieldset`
 * (rows of the same card).
 *
 * Deviation from the one-control `trailing` rule (`ui-standards.md`): a
 * chosen row carries its two arrows beside the check, because the order is
 * part of the choice and the widget list's arrows are the card's one way to
 * order. An unchosen row holds the arrows' place unseen, so the checks stay
 * in one column.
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
  // The draft's choice, or the picks so far while none is chosen.
  const chosen =
    draft.heroRingsPending ?? chosenHeroRings(layout.heroRingOrder ?? []);
  const rows: HeroRingId[] = [
    ...chosen.filter((id) => resolved.choices.includes(id)),
    ...resolved.choices.filter((id) => !chosen.includes(id)),
  ];
  const busy = draft.saveMutation.isPending;
  const toggle = (id: HeroRingId, on: boolean) =>
    draft.setHeroRings(
      on ? [...chosen, id] : chosen.filter((ring) => ring !== id),
    );
  const move = (id: HeroRingId, delta: -1 | 1) => {
    const from = chosen.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= chosen.length) return;
    const next = [...chosen];
    [next[from], next[to]] = [next[to], next[from]];
    draft.setHeroRings(next);
  };
  return (
    <fieldset data-slot="hero-ring-picker" className="min-w-0 space-y-3">
      {/* Labelled like the widget list's column header below it. */}
      <legend className="text-muted-foreground text-xs font-medium">
        {t("dashboard.heroRingsTitle")}
      </legend>
      {/* A line under the last ring too, so the list ends like every row in
          it and the widget list below starts on its own. */}
      <SettingRows className="border-b">
        {rows.map((id) => {
          const index = chosen.indexOf(id);
          const checked = index >= 0;
          const inputId = `hero-ring-${id}`;
          const label = t(HERO_RING_LABEL_KEYS[id]);
          return (
            <SettingRow
              key={id}
              data-ring={id}
              data-chosen={checked ? "true" : "false"}
              label={label}
              labelFor={inputId}
              trailing={
                <div className="flex items-center gap-1">
                  {/* An unchosen row holds the arrows' place, unseen, so
                      the checks stay in one column. */}
                  <div
                    className={checked ? "flex gap-1" : "invisible flex gap-1"}
                    aria-hidden={checked ? undefined : true}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      tabIndex={checked ? undefined : -1}
                      onClick={() => move(id, -1)}
                      disabled={busy || !checked || index === 0}
                      aria-label={`${label}: ${t("dashboard.moveUp")}`}
                      data-slot="hero-ring-up"
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      tabIndex={checked ? undefined : -1}
                      onClick={() => move(id, 1)}
                      disabled={busy || !checked || index === chosen.length - 1}
                      aria-label={`${label}: ${t("dashboard.moveDown")}`}
                      data-slot="hero-ring-down"
                    >
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="flex size-(--control-h) items-center justify-center pointer-coarse:size-11">
                    <Checkbox
                      id={inputId}
                      checked={checked}
                      disabled={busy || (checked && chosen.length === 1)}
                      onCheckedChange={(value) => toggle(id, value === true)}
                    />
                  </div>
                </div>
              }
            />
          );
        })}
      </SettingRows>
    </fieldset>
  );
}
