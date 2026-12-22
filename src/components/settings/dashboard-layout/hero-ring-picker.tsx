"use client";

import { ArrangeList, ArrangeSwitch } from "@/components/ui/arrange-list";
import { chosenHeroRings } from "@/lib/dashboard/hero-rings";
import type { DashboardLayout, HeroRingId } from "@/lib/dashboard-layout";
import { useTranslations } from "@/lib/i18n/context";
import { reorderById } from "@/lib/insights-layout-reorder";
import { useDailyMorning } from "@/lib/queries/use-daily-morning";

import { HERO_RING_LABEL_KEYS } from "./layout-model";
import type { DashboardLayoutDraft } from "./use-dashboard-layout-draft";

/**
 * Which rings the start page's score row shows, and in what order: one row
 * per ring the server offers (`DailyMorning.heroRings.choices`, the rings
 * with a value, the chosen ones and the cycle ring while it is tracked), a
 * switch per row, no limit. The chosen rings lead in their order and move
 * like the widget rows below them (`ArrangeList`: grip and arrows); the
 * others follow as fixed rows until switched on. At least one stays chosen;
 * the card saves the choice into the layout's `heroRingOrder` and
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
  // The draft's choice, or the picks so far while none is chosen.
  const chosen =
    draft.heroRingsPending ?? chosenHeroRings(layout.heroRingOrder ?? []);
  const busy = draft.saveMutation.isPending;
  const row = (id: HeroRingId) => {
    const checked = chosen.includes(id);
    const label = t(HERO_RING_LABEL_KEYS[id]);
    return {
      id,
      label,
      data: {
        "data-ring": id,
        "data-chosen": checked ? "true" : "false",
      } as Record<`data-${string}`, string>,
      trailing: (
        <ArrangeSwitch
          id={`hero-ring-${id}`}
          ariaLabel={label}
          checked={checked}
          disabled={busy || (checked && chosen.length === 1)}
          onCheckedChange={(on) =>
            draft.setHeroRings(
              on ? [...chosen, id] : chosen.filter((ring) => ring !== id),
            )
          }
        />
      ),
    };
  };
  return (
    <fieldset data-slot="hero-ring-picker" className="min-w-0 space-y-3">
      {/* Labelled like the widget list's column header below it. */}
      <legend className="text-muted-foreground text-xs font-medium">
        {t("dashboard.heroRingsTitle")}
      </legend>
      <ArrangeList
        disabled={busy}
        rowSlot="hero-ring-row"
        handleSlot="hero-ring-drag-handle"
        items={chosen.filter((id) => resolved.choices.includes(id)).map(row)}
        fixed={resolved.choices.filter((id) => !chosen.includes(id)).map(row)}
        onReorder={(fromId, toId) =>
          draft.setHeroRings(
            reorderById(
              chosen.map((id, order) => ({ id, order })),
              fromId,
              toId,
            ).map((r) => r.id),
          )
        }
      />
    </fieldset>
  );
}
