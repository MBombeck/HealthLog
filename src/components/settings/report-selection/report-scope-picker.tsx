"use client";

/**
 * The one scope picker. Both surfaces that choose what a report contains — the
 * export panel and the share-link create form — mount this exact component, so
 * two selection UIs cannot drift apart.
 *
 * Nothing is ever selected for the user. A picker with an empty selection
 * stays empty until someone ticks something, and the one shipped template is
 * reachable only through the button at the top that carries its name. One
 * click still gets a complete doctor's report, so nothing got slower — but the
 * click happened, and that is the whole difference between a chosen scope and
 * a scope somebody merely failed to untick.
 *
 * Twelve group rows plus a fenced tier below a separator. The fenced tier has
 * NO group checkbox: there is no control anywhere in this component that can
 * turn on more than one sensitive leaf at a time, and there is no select-all.
 * The fence uses no colour to mark itself — a separator, a heading, and
 * per-leaf controls. A red tint would be decoration; status colour is reserved
 * for meaning.
 *
 * The component is controlled: it owns no selection state, only which rows are
 * expanded and what each group looked like before it was switched off.
 *
 * Only what has data is offered (`src/lib/data/shown.ts`): a measurement leaf
 * without a reading and a record section without an entry are not rows, so a
 * group with none of them is not a row either. The answer
 * is the server's presence read; a failed read hides nothing.
 *
 * `surface` is required because Settings → Gesundheitsakte mounts the picker
 * twice on one page. Every test id under the picker ends with it, so each mount
 * stays uniquely addressable no matter how many surfaces adopt the component.
 */
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useTranslations } from "@/lib/i18n/context";
import { hasCount } from "@/lib/data/shown";
import {
  useInsightsPresence,
  type InsightsPresence,
} from "@/lib/queries/use-insights-presence";
import {
  isStructuredLeafId,
  REPORT_GROUPS,
  SENSITIVE_GROUP_ID,
  type ReportGroupId,
  type ReportLeafId,
} from "@/lib/report-selection/catalogue";
import {
  groupCheckState,
  groupCount,
  toggleGroup,
  toggleLeaf,
} from "@/lib/report-selection/panel-state";
import {
  STANDARD_TEMPLATE_LABEL_KEY,
  standardTemplateFor,
} from "@/lib/report-selection/template";

import { GroupRow } from "./group-row";
import { LeafGrid } from "./leaf-grid";
import type { ReportScopeSurface } from "./surface";

/**
 * The record section behind each structured leaf. Identity, emergency,
 * insurance and the anamnesis are the profile's own and always offered.
 */
const LEAF_SECTION: Partial<
  Record<ReportLeafId, keyof NonNullable<InsightsPresence["records"]>>
> = {
  LAB_RESULTS: "labs",
  IMAGING_EXAMS: "imaging",
  CUSTOM_METRICS: "customMetrics",
  MEDICATION_LIST: "medications",
  MEDICATION_ADMINISTRATIONS: "medications",
  MEDICATION_COMPLIANCE: "medications",
  MEDICATION_EFFECT: "medications",
  MEDICATION_SIDE_EFFECTS: "medications",
  GLP1_THERAPY: "medications",
  ALLERGIES: "allergies",
  ILLNESS_EPISODES: "illness",
  SYMPTOMS: "symptoms",
  SEIZURES: "seizures",
  VISITS: "visits",
  VISIT_QUESTIONS: "visitQuestions",
  SURGICAL_HISTORY: "surgeries",
  IMMUNIZATIONS: "immunizations",
  FAMILY_HISTORY: "familyHistory",
  CYCLE: "cycle",
};

/**
 * What the standard button leaves for the person to tick on a surface. A share
 * link goes to somebody else, so the questions written for a visit ride on it
 * only when they were chosen.
 */
const NOT_IN_STANDARD: Partial<
  Record<ReportScopeSurface, readonly ReportLeafId[]>
> = { share: ["VISIT_QUESTIONS"] };

export function ReportScopePicker({
  surface,
  selected,
  onChange,
  hiddenLeaves,
}: {
  /**
   * The mount this picker belongs to. Names every test id under it, so the two
   * pickers that share the Gesundheitsakte page never collide.
   */
  surface: ReportScopeSurface;
  selected: ReadonlySet<ReportLeafId>;
  onChange: (next: Set<ReportLeafId>) => void;
  /**
   * Leaves this surface must not offer at all. The share-link form passes the
   * insurance leaf: the server refuses it with a 422, and a control that
   * cannot be honoured has no business rendering.
   */
  hiddenLeaves?: readonly ReportLeafId[];
}) {
  const { t } = useTranslations();
  const idPrefix = useId();
  const [openGroups, setOpenGroups] = useState<ReadonlySet<ReportGroupId>>(
    new Set(),
  );
  // What each group looked like before it was switched off, so switching it
  // back on inside one session restores the pattern instead of flooding it.
  const [remembered, setRemembered] = useState<ReadonlySet<ReportLeafId>>(
    new Set(),
  );

  const presence = useInsightsPresence(true, {
    detail: true,
    fresh: true,
  });
  const hidden = new Set(hiddenLeaves ?? []);
  const data = presence.isError ? undefined : presence.data;
  const hasData = (leaf: ReportLeafId): boolean => {
    if (presence.isError) return true;
    if (!data) return false;
    if (!isStructuredLeafId(leaf))
      return (data.metrics?.[leaf]?.count ?? 0) > 0;
    if (leaf === "WORKOUTS") return data.hasWorkouts;
    if (leaf === "ECG_RECORDINGS") return data.hasEcgRecordings;
    // Any entry, not the overview's 90 days: a report can cover longer.
    if (leaf === "MOOD") return data.records?.mood !== false;
    if (leaf === "GLUCOSE_PANEL") return hasCount(data.metrics?.BLOOD_GLUCOSE);
    const section = LEAF_SECTION[leaf];
    return section ? data.records?.[section] !== false : true;
  };
  const groups = REPORT_GROUPS.map((group) => ({
    ...group,
    leaves: group.leaves.filter((leaf) => !hidden.has(leaf) && hasData(leaf)),
  })).filter((group) => group.leaves.length > 0);

  const plainGroups = groups.filter((g) => g.id !== SENSITIVE_GROUP_ID);
  const sensitiveGroup = groups.find((g) => g.id === SENSITIVE_GROUP_ID);

  const handleLeaf = (leaf: ReportLeafId) => {
    setRemembered(new Set(selected));
    onChange(toggleLeaf(selected, leaf));
  };

  const handleGroup = (
    group: ReportGroupId,
    leaves: readonly ReportLeafId[],
  ) => {
    setRemembered(new Set(selected));
    onChange(toggleGroup(selected, group, leaves, remembered));
  };

  return (
    <div className="space-y-3" data-testid={`report-scope-picker-${surface}`}>
      {/* The one-click way to a complete report. It is offered, never
          applied, and it stays offered so a person can come back to the
          standard set after experimenting. */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid={`report-apply-standard-${surface}`}
        // The whole template is stored: a section empty today (no lab result
        // yet) belongs in the saved report once it fills. Only the rows
        // below are filtered by what has data.
        onClick={() =>
          onChange(
            new Set(
              standardTemplateFor([
                ...hidden,
                ...(NOT_IN_STANDARD[surface] ?? []),
              ]),
            ),
          )
        }
      >
        {t("reportSelection.applyStandard", {
          template: t(STANDARD_TEMPLATE_LABEL_KEY),
        })}
      </Button>

      {/* Until the presence answer is in, the rows hold their place, so the
          list does not jump from nothing to a dozen rows. */}
      {presence.isPending ? (
        <Skeleton
          className="h-64 w-full rounded-lg"
          data-testid={`report-scope-picker-pending-${surface}`}
        />
      ) : null}

      <div className="divide-border/70 divide-y">
        {plainGroups.map((group) => (
          <GroupRow
            key={group.id}
            t={t}
            surface={surface}
            id={group.id}
            labelKey={group.labelKey}
            leaves={group.leaves}
            selected={selected}
            checkState={groupCheckState(group.leaves, selected)}
            count={groupCount(group.leaves, selected)}
            open={openGroups.has(group.id)}
            panelId={`${idPrefix}-${group.id}`}
            onToggleGroup={() => handleGroup(group.id, group.leaves)}
            onToggleLeaf={handleLeaf}
            onToggleOpen={() =>
              setOpenGroups((prev) => {
                const next = new Set(prev);
                if (next.has(group.id)) next.delete(group.id);
                else next.add(group.id);
                return next;
              })
            }
          />
        ))}
      </div>

      {sensitiveGroup ? (
        <div data-testid={`report-sensitive-tier-${surface}`}>
          <Separator className="my-4" />
          <p className="text-muted-foreground mb-2 text-xs font-medium">
            {t(sensitiveGroup.labelKey)}
          </p>
          <LeafGrid
            t={t}
            surface={surface}
            leaves={sensitiveGroup.leaves}
            selected={selected}
            onToggle={handleLeaf}
          />
        </div>
      ) : null}
    </div>
  );
}
