"use client";

import { useId } from "react";

import { SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { useAuth } from "@/hooks/use-auth";
import { OPTIONAL_ASK_KINDS } from "@/lib/daily/ask-intents";
import { HERO_ITEM_KINDS } from "@/lib/daily/priority-item";
import type { DashboardLayout } from "@/lib/dashboard-layout";
import { useTranslations } from "@/lib/i18n/context";

import { HERO_ITEM_LABEL_KEYS } from "./layout-model";
import type { DashboardLayoutDraft } from "./use-dashboard-layout-draft";

/**
 * The top of the start page: whether the score row shows, whether it
 * carries the strain ring beside the three scores (off by default, hidden
 * with the recovery module), and which categories may ask in the ask card. One switch per optional category
 * (`OPTIONAL_ASK_KINDS`); a dose past its time and the admin's setup and
 * consent questions always ask, and the line under the rows says so. The
 * switches are the rows of the card the fieldset stands in.
 * Stored as the layout's `enabledHeroItemKinds`, which the server's ask
 * policy reads, so the app follows the same switches.
 */
export function HeroSettingsFieldset({
  layout,
  draft,
}: {
  layout: DashboardLayout;
  draft: DashboardLayoutDraft;
}) {
  const { t } = useTranslations();
  const heroNoteId = useId();
  const todayCardSwitchId = useId();
  const strainSwitchId = useId();
  // The strain ring belongs to the recovery module: with it off, no switch.
  const recoveryOn = useAuth().user?.modules?.recovery !== false;
  const { saveMutation, setTodayCardVisible, toggleHeroItem, toggleScoreRing } =
    draft;
  return (
    <fieldset
      aria-describedby={heroNoteId}
      data-slot="hero-content-settings"
      className="min-w-0 space-y-3"
    >
      <legend className="text-foreground text-sm font-medium">
        {t("dashboard.morning.heroItemsTitle")}
      </legend>
      <SettingRows>
        {/* The score row can be switched off; shown is the default. The ask
            card cannot: it shows only when something asks. */}
        <SwitchRow
          label={t("dashboard.scoreRowVisible")}
          id={todayCardSwitchId}
          checked={layout.todayCardVisible !== false}
          onCheckedChange={setTodayCardVisible}
          disabled={saveMutation.isPending}
          data-slot="today-card-switch"
        />
        {recoveryOn ? (
          <SwitchRow
            label={t("dashboard.scoreRowStrain")}
            id={strainSwitchId}
            checked={(layout.selectedScoreRings ?? []).includes("STRAIN_SCORE")}
            onCheckedChange={(on) => toggleScoreRing("STRAIN_SCORE", on)}
            disabled={
              saveMutation.isPending || layout.todayCardVisible === false
            }
            data-slot="score-row-strain-switch"
          />
        ) : null}
        {OPTIONAL_ASK_KINDS.map((kind) => {
          const inputId = `hero-item-${kind}`;
          const checked = (
            layout.enabledHeroItemKinds ?? HERO_ITEM_KINDS
          ).includes(kind);
          return (
            <SwitchRow
              key={kind}
              label={t(HERO_ITEM_LABEL_KEYS[kind])}
              id={inputId}
              checked={checked}
              onCheckedChange={(value) => toggleHeroItem(kind, value)}
              disabled={saveMutation.isPending}
              aria-label={t(HERO_ITEM_LABEL_KEYS[kind])}
              data-slot="hero-item-switch"
              data-kind={kind}
            />
          );
        })}
      </SettingRows>
      <p id={heroNoteId} className="text-foreground text-sm">
        {t("dashboard.asksAlwaysShown")}
      </p>
    </fieldset>
  );
}
