"use client";

/**
 * v1.16.1 — Settings → AI "Coach preferences" card.
 *
 * The prompt-tuning form moved out of the in-chat sheet
 * (`coach-settings-sheet.tsx`, retired) into the AI settings section so
 * model + behaviour live in one place; the chat header keeps a gear
 * that deep-links here. Reads + writes `/api/auth/me/coach-prefs`
 * through the shared `useCoachPrefs` / `useSaveCoachPrefs` pair — the
 * same persisted row the chat's "What I draw on" rail edits.
 *
 * Two cards over one draft and one save: how the Coach answers (tone, reply
 * length, thinking depth, its suggestions) and what it sees. The data scope
 * has one source of truth, `excludeMetrics`, shown as the list of what the
 * Coach sees (checked = not excluded). Every setting is a row of the one
 * shape, its value or switch on the right.
 */
import { useState } from "react";
import { Eye, Loader2, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { SettingsCardRowsFoot } from "@/components/settings/_card-rows-foot";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingLinkRow } from "@/components/ui/setting-link-row";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Skeleton } from "@/components/ui/skeleton";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { useTranslations } from "@/lib/i18n/context";
import { useCoachPrefs, useSaveCoachPrefs } from "@/hooks/use-coach-prefs";
import {
  CoachReasoningSelect,
  reasoningStateOrDefault,
} from "@/components/insights/coach-panel/coach-reasoning-field";
import { useAiCapability, useCoachReasoning } from "@/hooks/use-ai-capability";
import { COACH_FOLLOW_UP_UI_KEYS } from "@/lib/ai/coach/dialog-keys";
import { HISTORY_REACH_DAYS, lookbackText } from "@/lib/ai/coach/history-reach";
import type {
  CoachExcludeMetric,
  CoachPrefs,
  CoachTone,
  CoachVerbosity,
} from "@/lib/validations/coach-prefs";
import {
  DEFAULT_COACH_PREFS,
  coachReasoningLevel,
} from "@/lib/ai/coach/prefs-constants";

/**
 * Everything the Coach can be kept from, in one list. The stored field is
 * still the exclusion list (`excludeMetrics`); the switches show its inverse,
 * so "on" reads "the Coach sees this". The list used to be two: "Exclude
 * metrics" (on = hidden) and "Send context" (on = sent), with sleep in both,
 * and a switch label that only made sense read backwards.
 */
const SEEN_OPTIONS: CoachExcludeMetric[] = [
  "bp",
  "weight",
  "pulse",
  "mood",
  "compliance",
  "hrv",
  "sleep",
  "resting_hr",
  "steps",
  "medications",
  "anthropometrics",
];

/**
 * One sentence on what the Coach reads at the saved setting: how many of the
 * switches above it are on and how far back it looks, in the words the
 * lookback picker uses. The switches are the limit every Coach read obeys
 * (`coachExclusions`). The saved clusters are not: they only choose what a
 * question starts with, and the Coach's tools read past them.
 */
function sourcesSummary(
  prefs: CoachPrefs,
  t: ReturnType<typeof useTranslations>["t"],
): string {
  const params = {
    count: SEEN_OPTIONS.filter((m) => !prefs.excludeMetrics.includes(m)).length,
    total: SEEN_OPTIONS.length,
  };
  const window = prefs.defaultWindow;
  if (HISTORY_REACH_DAYS[window] === null) {
    return t("insights.coach.settingsSourcesSummaryAll", params);
  }
  return t("insights.coach.settingsSourcesSummary", {
    ...params,
    window: t(
      `insights.coach.lookback.option.${window}`,
      lookbackText(window).optionParams,
    ),
  });
}

/** The rows' shape while the stored preferences load. */
function CoachPrefsSkeleton() {
  return (
    <SettingRows data-slot="coach-prefs-skeleton">
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          data-setting-row=""
          className="flex min-h-14 items-center justify-between gap-4 py-2"
        >
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-20" />
        </div>
      ))}
    </SettingRows>
  );
}

export interface CoachPrefsSectionProps {
  isAuthenticated: boolean;
}

export function CoachPrefsSection({ isAuthenticated }: CoachPrefsSectionProps) {
  const { t } = useTranslations();
  const coach = useAiCapability("coach");
  const reasoningState = reasoningStateOrDefault(useCoachReasoning());

  const prefsQuery = useCoachPrefs({ enabled: isAuthenticated });
  const persisted = prefsQuery.data;

  // Local working copy edited by the form; re-syncs to the persisted
  // shape on every fetch via the in-render setState pattern (the
  // `react-hooks/set-state-in-effect` rule rejects setState inside an
  // effect when the source is a query result).
  const [draft, setDraft] = useState<CoachPrefs>(DEFAULT_COACH_PREFS);
  const [lastSeenPersisted, setLastSeenPersisted] = useState<CoachPrefs | null>(
    null,
  );
  if (persisted && persisted !== lastSeenPersisted) {
    setLastSeenPersisted(persisted);
    setDraft(persisted);
  }

  const save = useSaveCoachPrefs({
    onSuccess: () => {
      toast.success(t("insights.coach.settingsSaved"));
    },
    // v1.32.22 — a concurrent write advanced the row since this edit was
    // based. The hook already refetched (so the form re-syncs to server truth
    // and the token advances); nudge the user to re-apply and save again.
    onConflict: () => {
      toast.message(t("common.conflictReloaded"));
    },
  });

  function setExcluded(metric: CoachExcludeMetric, excluded: boolean) {
    setDraft((prev) => ({
      ...prev,
      excludeMetrics: excluded
        ? Array.from(new Set([...prev.excludeMetrics, metric]))
        : prev.excludeMetrics.filter((m) => m !== metric),
    }));
  }

  const isLoading = isAuthenticated && !persisted;

  const saveButton = (slot: string) => (
    <SettingsCardRowsFoot>
      <Button
        type="button"
        size="sm"
        onClick={() => save.mutate(draft)}
        disabled={save.isPending || isLoading}
        data-slot={slot}
      >
        {save.isPending ? (
          <Loader2
            className="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : null}
        {t("insights.coach.settingsSave")}
      </Button>
    </SettingsCardRowsFoot>
  );
  const ready = !isLoading;

  return (
    <>
      <SettingsCard flush data-slot="coach-prefs-section">
        <SettingsCardHeader
          rows
          anchor="coach-preferences"
          icon={SlidersHorizontal}
          title={t("insights.coach.settingsTitle")}
        />
        {isLoading && prefsQuery.isError ? (
          // A failed read is not the defaults: the form would save them over
          // the stored preferences. Say so and offer the read again.
          <QueryErrorRow
            inset
            error={prefsQuery.error}
            onRetry={() => void prefsQuery.refetch()}
          />
        ) : isLoading ? (
          <CoachPrefsSkeleton />
        ) : (
          <SettingRows data-slot="coach-prefs-rows">
            <SettingRow
              label={t("insights.coach.settingsToneLabel")}
              labelFor="coach-prefs-tone"
              trailing={
                <RowValueSelect
                  id="coach-prefs-tone"
                  data-slot="coach-prefs-tone"
                  value={draft.tone}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      tone: e.target.value as CoachTone,
                    }))
                  }
                >
                  <option value="warm">
                    {t("insights.coach.settingsToneWarm")}
                  </option>
                  <option value="neutral">
                    {t("insights.coach.settingsToneNeutral")}
                  </option>
                  <option value="concise">
                    {t("insights.coach.settingsToneConcise")}
                  </option>
                </RowValueSelect>
              }
            />

            {/* The concise tone forces "brief" server-side (system-prompt.ts,
                buildPrefsPrefix), so the picker is locked there, showing
                "brief", with the reason as the meta line. */}
            <SettingRow
              label={t("insights.coach.settingsVerbosityLabel")}
              labelFor="coach-prefs-verbosity"
              metaId="coach-prefs-verbosity-note"
              meta={
                draft.tone === "concise" ? (
                  <span data-slot="coach-prefs-verbosity-concise-hint">
                    {t("insights.coach.settingsVerbosityConciseHint")}
                  </span>
                ) : undefined
              }
              trailing={
                <RowValueSelect
                  id="coach-prefs-verbosity"
                  data-slot="coach-prefs-verbosity"
                  value={draft.tone === "concise" ? "brief" : draft.verbosity}
                  disabled={draft.tone === "concise"}
                  aria-describedby={
                    draft.tone === "concise"
                      ? "coach-prefs-verbosity-note"
                      : undefined
                  }
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      verbosity: e.target.value as CoachVerbosity,
                    }))
                  }
                >
                  <option value="brief">
                    {t("insights.coach.settingsVerbosityBrief")}
                  </option>
                  <option value="default">
                    {t("insights.coach.settingsVerbosityDefault")}
                  </option>
                  <option value="detailed">
                    {t("insights.coach.settingsVerbosityDetailed")}
                  </option>
                </RowValueSelect>
              }
            />

            {/* How hard the Coach thinks; the same field sits in the Coach's
                quick settings. */}
            <CoachReasoningSelect
              id="coach-prefs-reasoning"
              variant="row"
              value={coachReasoningLevel(draft)}
              state={reasoningState}
              onChange={(reasoning) =>
                setDraft((prev) => ({ ...prev, reasoning }))
              }
            />

            {/* The Coach's occasional reminder to measure a metric more
                regularly; off means no suggestion card ever surfaces. */}
            <SwitchRow
              label={t("coach.settings.reminderSuggestionsLabel")}
              id="coach-prefs-reminder-suggestions"
              data-slot="coach-prefs-reminder-suggestions"
              checked={draft.reminderSuggestions?.enabled ?? true}
              onCheckedChange={(next) =>
                setDraft((prev) => ({
                  ...prev,
                  reminderSuggestions: {
                    enabled: next,
                    stopped: prev.reminderSuggestions?.stopped ?? false,
                    dismissedCadences:
                      prev.reminderSuggestions?.dismissedCadences ?? [],
                    lastSuggestedAt:
                      prev.reminderSuggestions?.lastSuggestedAt ?? null,
                  },
                }))
              }
            />

            {/* Follow-up chips under the Coach's latest answer. Absent in
                the saved prefs means on. */}
            <SwitchRow
              label={t(COACH_FOLLOW_UP_UI_KEYS.settingLabel)}
              id="coach-prefs-follow-up-chips"
              data-slot="coach-prefs-follow-up-chips"
              checked={draft.followUpChips !== false}
              onCheckedChange={(next) =>
                setDraft((prev) => ({ ...prev, followUpChips: next }))
              }
            />
          </SettingRows>
        )}
        {saveButton("coach-prefs-save")}
      </SettingsCard>

      {ready ? (
        <SettingsCard flush data-slot="coach-prefs-sees-card">
          <SettingsCardHeader
            rows
            icon={Eye}
            title={t("insights.coach.settingsSeesLabel")}
            titleId="coach-prefs-sees-label"
          />
          {/* What the Coach sees: checked = not excluded. */}
          <SettingRows
            role="group"
            aria-labelledby="coach-prefs-sees-label"
            data-slot="coach-prefs-sees-list"
          >
            {SEEN_OPTIONS.map((metric) => (
              <SwitchRow
                key={metric}
                label={t(`insights.coach.metric.${metric}`)}
                id={`coach-prefs-sees-${metric}`}
                data-slot={`coach-prefs-sees-${metric}`}
                checked={!draft.excludeMetrics.includes(metric)}
                onCheckedChange={(next) => setExcluded(metric, !next)}
              />
            ))}
            {/* Data clusters and the analysis window have one owner: "What I
                can see" behind the Coach's settings gear, which
                `/coach?settings=data` opens directly. The row says what the
                Coach reads at the saved setting and leads there. Only while
                the Coach can open: without it the link would bounce back to
                Insights. */}
            {coach.available ? (
              <SettingLinkRow
                data-slot="coach-prefs-sources-pointer"
                href="/coach?settings=data"
                label={t("insights.coach.settingsSourcesPointerLink")}
                meta={
                  <span data-slot="coach-prefs-sources-summary">
                    {sourcesSummary(draft, t)}
                  </span>
                }
              />
            ) : null}
          </SettingRows>
          {saveButton("coach-prefs-sees-save")}
        </SettingsCard>
      ) : null}
    </>
  );
}
