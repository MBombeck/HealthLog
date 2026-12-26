/**
 * Saving an edit without touching its time sends the stored time back to the
 * millisecond.
 *
 * The date-time field holds whole minutes, and every edit form re-parsed its
 * text on save. A note on a blood pressure reading therefore moved one half
 * of the pair, a note on a synced weight made the next full sync store the
 * weight again, and a mood entry logged abroad moved to another day.
 *
 * Each form below opens a row stored at 37.123 seconds past the minute and is
 * saved as it opened. `date-time-field-instant-guard.test.ts` keeps a new
 * edit form on the same rule.
 *
 * Mutation check, run: ignoring the stored instant in `instantFromField`
 * turns every case red.
 */
import { useEffect, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { expect, it } from "vitest";

import { stubFetch } from "../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../tests/browser/render";
import { CustomMetricHistoryList } from "@/components/custom-metrics/custom-metric-history-list";
import { EncounterSheet } from "@/components/encounters/encounter-sheet";
import { LabHistoryList } from "@/components/labs/lab-history-list";
import type { LabResultDto } from "@/components/labs/types";
import { MeasurementEditSheet } from "@/components/measurements/list/measurement-edit-sheet";
import { useMeasurementEdit } from "@/components/measurements/list/use-measurement-edit";
import { useMeasurementRowDisplay } from "@/components/measurements/list/use-measurement-row-display";
import { IntakeEditDialog } from "@/components/medications/intake-edit-dialog";
import { MoodList } from "@/components/mood/mood-list";
import { SeizureSheet } from "@/components/seizures/seizure-sheet";
import { EditSymptomEventSheet } from "@/components/symptoms/symptom-edit-sheets";
import type { Encounter } from "@/hooks/use-encounters";
import type { SeizureEventDTO } from "@/lib/seizures/shared";
import type { SymptomEventDTO } from "@/lib/symptoms/shared";

const STORED = "2026-10-01T08:00:37.123Z";
const EVENT = "2026-09-30T18:20:11.004Z";

function MeasurementEdit() {
  const display = useMeasurementRowDisplay();
  const deleteMutation = useMutation({ mutationFn: async (_: string) => {} });
  const edit = useMeasurementEdit({ display, deleteMutation });
  const { startEdit } = edit;
  useEffect(() => {
    startEdit({
      id: "m",
      type: "WEIGHT",
      value: 80,
      unit: "kg",
      source: "WITHINGS",
      measuredAt: STORED,
      notes: null,
      glucoseContext: null,
    });
    // Open once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <MeasurementEditSheet edit={edit} display={display} />;
}

const lab = {
  id: "l",
  biomarkerId: "b",
  panel: null,
  analyte: "Ferritin",
  value: 80,
  valueText: null,
  unit: "ng/ml",
  converted: false,
  sourceValue: null,
  sourceUnit: null,
  referenceLow: null,
  referenceHigh: null,
  catalogReferenceLow: null,
  catalogReferenceHigh: null,
  rangeStatus: "unknown",
  takenAt: STORED,
  hasNote: false,
} as unknown as LabResultDto;

const mood = {
  id: "e",
  date: "2026-10-01",
  mood: "GUT",
  score: 4,
  tags: [],
  tagKeys: [],
  ratedFactors: [],
  note: null,
  context: { eventType: "OTHER", eventAt: EVENT },
  tz: "America/New_York",
  source: "MANUAL",
  moodLoggedAt: STORED,
};

interface Case {
  form: ReactNode;
  method: "PUT" | "PATCH";
  path: string;
  /** The row's own Edit, where the form does not open by itself. */
  edit?: string;
  times: Record<string, unknown>;
}

const noop = () => {};

const CASES: Record<string, Case> = {
  measurement: {
    form: <MeasurementEdit />,
    method: "PUT",
    path: "/api/measurements/m",
    times: { measuredAt: STORED },
  },
  mood: {
    form: <MoodList />,
    method: "PUT",
    path: "/api/mood-entries/e",
    edit: "Edit",
    times: {
      moodLoggedAt: STORED,
      context: expect.objectContaining({ eventAt: EVENT }),
    },
  },
  "lab result": {
    form: <LabHistoryList readings={[lab]} />,
    method: "PUT",
    path: "/api/labs/l",
    edit: "Edit reading",
    times: { takenAt: STORED },
  },
  "custom metric": {
    form: (
      <CustomMetricHistoryList
        customMetricId="c"
        entries={[
          {
            id: "v",
            customMetricId: "c",
            value: 5,
            unit: "kg",
            measuredAt: STORED,
            note: null,
            createdAt: STORED,
          },
        ]}
        unit="kg"
        decimals={null}
      />
    ),
    method: "PATCH",
    path: "/api/custom-metrics/c/entries/v",
    edit: "Edit value",
    times: { measuredAt: STORED },
  },
  symptom: {
    form: (
      <EditSymptomEventSheet
        event={
          {
            id: "s",
            definitionId: "d",
            occurredAt: STORED,
            intensity: 3,
            note: null,
            episodeId: null,
          } as SymptomEventDTO
        }
        label="Headache"
        onClose={noop}
      />
    ),
    method: "PATCH",
    path: "/api/symptoms/events/s",
    times: { occurredAt: STORED },
  },
  seizure: {
    form: (
      <SeizureSheet
        open
        onClose={noop}
        event={
          {
            id: "z",
            onsetAt: STORED,
            rescueDoses: [],
          } as unknown as SeizureEventDTO
        }
        types={[]}
        defaultTypeId={null}
        canManage
      />
    ),
    method: "PATCH",
    path: "/api/seizures/events/z",
    times: { onsetAt: STORED },
  },
  intake: {
    form: (
      <IntakeEditDialog
        medicationId="m"
        event={{ id: "i", takenAt: STORED, skipped: false }}
        onClose={noop}
      />
    ),
    method: "PUT",
    path: "/api/medications/m/intake/i",
    times: { takenAt: STORED },
  },
  visit: {
    form: (
      <EncounterSheet
        open
        onOpenChange={noop}
        encounter={
          {
            id: "n",
            occurredAt: STORED,
            status: "DONE",
            kind: "OTHER",
            practitioner: null,
            reason: null,
            outcome: null,
            bodySite: null,
            laterality: null,
          } as unknown as Encounter
        }
      />
    ),
    method: "PATCH",
    path: "/api/encounters/n",
    times: { occurredAt: STORED },
  },
};

it.each(Object.entries(CASES))(
  "%s",
  async (_, { form, method, path, edit, times }) => {
    const api = stubFetch()
      .on("GET", /.*/, { data: [] })
      .on("GET", "/api/mood-entries", {
        data: { entries: [mood], meta: { total: 1 } },
      })
      .on("GET", "/api/mood/linked-context", { status: 404, error: "none" })
      .on("GET", "/api/mood/tags", { data: { categories: [] } })
      .on("GET", "/api/labs/l", { data: { ...lab, note: null } })
      .on(method, path, { data: {} });
    const { screen } = await renderWithApp(form);
    if (edit) {
      await screen.getByRole("button", { name: edit }).first().click();
    }
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect.poll(() => api.calls(method, path).length).toBe(1);
    expect(api.calls(method, path)[0].body).toMatchObject(times);
  },
);
