"use client";

/**
 * Which visit's questions the report or the share link carries.
 *
 * Shown wherever the questions leaf is ticked and a visit has one to print,
 * outside the collapsible picker, so a remembered selection never prints a
 * list without naming whose it is. It starts at the visit the form was opened
 * for, else at the next one, and the form sends its id: two visits on one day
 * stay apart. It stays at that visit. One that has nothing left to print is
 * not replaced by another; the field is empty then and no question prints.
 *
 * On a share link nothing is chosen ahead (`preselect: false`): the link goes
 * to somebody else, so the field starts at "None" and the person picks.
 */
import { useId, useState } from "react";

import { encounterKindText } from "@/components/encounters/encounter-labels";
import { useTodayKey } from "@/components/day/use-today-key";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useEncounters, type Encounter } from "@/hooks/use-encounters";
import {
  useDisplayTimezone,
  useFormatters,
  useTranslations,
} from "@/lib/i18n/context";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import { userDayKey } from "@/lib/tz/format";

export interface ReportVisitChoice {
  /** The visits with an open question, soonest first. */
  visits: Encounter[];
  /** The id to send; undefined when the questions are not in the scope. */
  encounterId: string | undefined;
  choose: (id: string) => void;
  /** Whether "none" is an answer the person can give. */
  optional: boolean;
}

export function useReportVisit(
  selected: ReadonlySet<ReportLeafId>,
  {
    initial = null,
    preselect = true,
  }: {
    /** The visit the form was opened for. */
    initial?: string | null;
    preselect?: boolean;
  } = {},
): ReportVisitChoice {
  const [chosen, choose] = useState(initial);
  const today = useTodayKey();
  const timeZone = useDisplayTimezone();
  const wanted = selected.has("VISIT_QUESTIONS");
  const { data } = useEncounters(wanted);
  // The server's own rule (`visitsWithOpenQuestions`): planned, today or
  // later. A visit earlier today is in the past half of the list.
  const visits = [...(data?.past ?? []), ...(data?.upcoming ?? [])]
    .filter(
      (visit) =>
        visit.status === "PLANNED" &&
        visit.questions?.some((question) => !question.done) &&
        userDayKey(new Date(visit.occurredAt), timeZone) >= today,
    )
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  // Kept once shown: the list is read again while the form is open, and the
  // next visit must not take the place of the one the person has seen.
  if (preselect && !chosen && wanted && visits[0]) choose(visits[0].id);
  const visit = visits.find(({ id }) => id === chosen);
  return {
    visits: wanted ? visits : [],
    // Until the list is in, the visit the form was opened for stands.
    encounterId: wanted
      ? data
        ? visit?.id
        : (chosen ?? undefined)
      : undefined,
    choose,
    optional: !preselect,
  };
}

export function ReportVisitSelect({
  visits,
  encounterId,
  choose,
  optional,
}: ReportVisitChoice) {
  const { t } = useTranslations();
  const format = useFormatters();
  const id = useId();
  if (visits.length === 0) return null;
  return (
    <div className="space-y-1.5" data-slot="report-visit-select">
      <Label htmlFor={id}>{t("encounters.questions.title")}</Label>
      <NativeSelect
        id={id}
        value={encounterId ?? ""}
        onChange={(event) => choose(event.target.value)}
      >
        {optional ? (
          <option value="">{t("encounters.questions.none")}</option>
        ) : encounterId ? null : (
          <option value="" disabled hidden />
        )}
        {visits.map((visit) => (
          <option key={visit.id} value={visit.id}>
            {`${format.dateTime(visit.occurredAt)}, ${
              visit.practitioner?.name ?? encounterKindText(t, visit.kind)
            }`}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
