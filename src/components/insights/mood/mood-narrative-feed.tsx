"use client";

import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarDays,
  Clock,
  Flame,
  Tag,
  Target,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import type { ComponentType } from "react";

import { useFormatters, useTranslations } from "@/lib/i18n/context";

/**
 * v1.8.6 — narrative takeaway feed.
 *
 * The "read this first" layer above the mood charts: a ranked, compact
 * list of plain-language takeaways the server already gated on its
 * thresholds. The component is a pure renderer — every gating decision
 * lives in `computeMoodNarratives`, so an empty array renders nothing
 * (no platitude placeholders). Each row resolves its i18n template with
 * the server-supplied vars; the weekday key is itself an i18n key so it
 * localises with the rest of the bundle. Notes render as plain React
 * text children (no markdown library — XSS posture).
 */

export interface MoodNarrativeItem {
  kind: string;
  messageKey: string;
  vars: Record<string, string>;
}

const ICONS: Record<string, ComponentType<{ className?: string }>> = {
  "weekday-dip": TrendingDown,
  "weekday-peak": CalendarDays,
  trend: TrendingUp,
  weekend: CalendarDays,
  "in-target": Target,
  streak: Flame,
  "time-of-day": Clock,
};

function pickIcon(item: MoodNarrativeItem): ComponentType<{
  className?: string;
}> {
  if (item.kind === "trend") {
    return item.vars.direction === "down" ? TrendingDown : TrendingUp;
  }
  if (item.kind === "weekend") {
    return item.vars.direction === "down" ? ArrowDownRight : ArrowUpRight;
  }
  return ICONS[item.kind] ?? Tag;
}

/**
 * Kinds the page already shows as rows: the tag lift and drop are the top
 * rows of the influence list, so their sentence form is not repeated here.
 * The server keeps sending them for the native clients.
 */
const SHOWN_ELSEWHERE = new Set(["tag-lift", "tag-drop"]);

/** Vars carrying a one-decimal score figure (`mood-narratives.ts`). */
const DECIMAL_VARS = ["delta", "value"] as const;

export function MoodNarrativeFeed({
  items: allItems,
}: {
  items: MoodNarrativeItem[];
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const items = allItems.filter((item) => !SHOWN_ELSEWHERE.has(item.kind));

  if (items.length === 0) return null;

  return (
    // The takeaways are short one-liners, so they lay out two-up on
    // anything wider than a phone; every card keeps its column width, a
    // lone one too (`card-grid-2`, globals.css).
    <ul
      className="card-grid-2 grid gap-2"
      data-slot="mood-narrative-feed"
      aria-label={t("insights.mood.narrative.title")}
    >
      {items.map((item, index) => {
        const Icon = pickIcon(item);
        // The weekday key is itself an i18n key — resolve it before
        // interpolating so the sentence reads in the active locale.
        const vars: Record<string, string> = { ...item.vars };
        if (vars.weekdayKey) vars.weekday = t(vars.weekdayKey);
        if (vars.bucketKey) vars.bucket = t(vars.bucketKey);
        // The server spells the score figures with a full stop so they
        // survive JSON unchanged; they are printed in the reader's notation.
        for (const name of DECIMAL_VARS) {
          const raw = vars[name];
          const value = raw === undefined ? Number.NaN : Number(raw);
          if (Number.isFinite(value)) vars[name] = fmt.number(value, 1);
        }
        return (
          <li
            key={`${item.kind}-${index}`}
            className="bg-card border-border flex h-full items-start gap-3 rounded-lg border p-3"
          >
            <Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" />
            <p className="text-foreground/90 text-sm leading-snug">
              {t(item.messageKey, vars)}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
