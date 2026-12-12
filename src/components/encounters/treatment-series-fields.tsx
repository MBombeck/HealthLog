"use client";

/**
 * The treatment-series form's fields. The conditions picker is the visit
 * form's, and follows the illness module the same way: off, it is not there.
 */
import { DateField } from "@/components/ui/date-field";
import { FieldGroup } from "@/components/ui/field-group";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";

import { ENCOUNTER_KINDS, encounterKindText } from "./encounter-labels";
import { ConditionLinkPicker } from "./encounter-link-pickers";
import { PractitionerCombobox } from "./practitioner-combobox";
import type { TreatmentSeriesDraft } from "./treatment-series-draft";

export function TreatmentSeriesFields({
  draft,
  patch,
  enabled,
}: {
  draft: TreatmentSeriesDraft;
  patch: (part: Partial<TreatmentSeriesDraft>) => void;
  /** False while the sheet is closed, so the picker does not read. */
  enabled: boolean;
}) {
  const { t } = useTranslations();
  const { user } = useAuth();
  const illnessOn = user?.modules?.illness === true;

  return (
    <div className="space-y-4" data-slot="treatment-series-form">
      <FieldGroup
        htmlFor="series-title"
        label={t("treatmentSeries.form.title")}
      >
        <Input
          id="series-title"
          value={draft.title}
          maxLength={200}
          placeholder={t("treatmentSeries.form.titlePlaceholder")}
          onChange={(event) => patch({ title: event.target.value })}
          data-testid="series-title"
        />
      </FieldGroup>

      <div className="grid grid-cols-2 gap-3">
        <FieldGroup
          htmlFor="series-planned"
          label={t("treatmentSeries.form.plannedSessions")}
        >
          <Input
            id="series-planned"
            inputMode="numeric"
            value={draft.plannedSessions}
            onChange={(event) =>
              patch({ plannedSessions: event.target.value.replace(/\D/g, "") })
            }
            data-testid="series-planned"
          />
        </FieldGroup>
        <FieldGroup htmlFor="series-kind" label={t("encounters.form.kind")}>
          <NativeSelect
            id="series-kind"
            value={draft.kind}
            onChange={(event) => patch({ kind: event.target.value })}
          >
            {ENCOUNTER_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {encounterKindText(t, kind)}
              </option>
            ))}
          </NativeSelect>
        </FieldGroup>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <FieldGroup
          htmlFor="series-starts-on"
          label={t("treatmentSeries.form.startsOn")}
        >
          <DateField
            id="series-starts-on"
            value={draft.startsOn}
            onChange={(value) => patch({ startsOn: value })}
            required
            data-testid="series-starts-on"
          />
        </FieldGroup>
        <FieldGroup
          htmlFor="series-valid-until"
          label={t("treatmentSeries.form.validUntil")}
        >
          <DateField
            id="series-valid-until"
            value={draft.validUntil}
            min={draft.startsOn || undefined}
            onChange={(value) => patch({ validUntil: value })}
            data-testid="series-valid-until"
          />
        </FieldGroup>
      </div>

      <FieldGroup
        htmlFor="series-prescriber"
        label={t("treatmentSeries.prescriber")}
      >
        <PractitionerCombobox
          value={draft.prescriber?.id ?? null}
          selected={draft.prescriber}
          onChange={(next) => patch({ prescriber: next })}
          label={t("treatmentSeries.prescriber")}
          slot="series-prescriber-trigger"
        />
      </FieldGroup>
      <FieldGroup
        htmlFor="series-performer"
        label={t("treatmentSeries.performer")}
      >
        <PractitionerCombobox
          value={draft.performer?.id ?? null}
          selected={draft.performer}
          onChange={(next) => patch({ performer: next })}
          label={t("treatmentSeries.performer")}
          slot="series-performer-trigger"
        />
      </FieldGroup>

      {illnessOn ? (
        <ConditionLinkPicker
          slot="series-condition"
          enabled={enabled}
          anchor={draft.startsOn || null}
          linked={draft.conditions}
          selected={draft.episodeIds}
          onChange={(ids) => patch({ episodeIds: ids })}
        />
      ) : null}

      <FieldGroup htmlFor="series-note" label={t("treatmentSeries.form.note")}>
        <Textarea
          id="series-note"
          rows={2}
          value={draft.note}
          onChange={(event) => patch({ note: event.target.value })}
        />
      </FieldGroup>
    </div>
  );
}
