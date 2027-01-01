"use client";

/**
 * The two edit sheets of the symptoms section (v1.40): one occurrence (how
 * strong, when, the note, the illness it is filed against) and one symptom
 * (its name and icon). Same `ResponsiveSheet` + `FieldGroup` + `SliderField`
 * vocabulary as the entry form, with Cancel + Save in the sheet footer like
 * the illness day sheet.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DateTimeField } from "@/components/ui/date-time-field";
import { FieldGroup } from "@/components/ui/field-group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { SliderField } from "@/components/ui/slider";
import { localizedApiError } from "@/lib/api/localized-error";
import { useFormTimezone } from "@/hooks/use-form-timezone";
import { useTranslations } from "@/lib/i18n/context";
import { onEnterKey } from "@/lib/keyboard/text-entry";
import {
  SYMPTOM_INTENSITY_MAX,
  SYMPTOM_INTENSITY_MIN,
  type SymptomDefinitionDTO,
  type SymptomEventDTO,
} from "@/lib/symptoms/shared";
import { useIllnessEpisodes } from "@/components/illness/use-illness";

import {
  effectiveEpisodeId,
  EpisodeLinkField,
  linkableEpisodes,
} from "./episode-link-field";
import { SymptomIconPicker } from "./symptom-icon-picker";
import {
  useUpdateSymptomDefinition,
  useUpdateSymptomEvent,
} from "./use-symptoms";
import {
  instantFieldValue,
  instantFromField,
  nowFieldValue,
} from "@/lib/tz/instant-field";

export function EditSymptomEventSheet({
  event,
  label,
  onClose,
}: {
  event: SymptomEventDTO;
  label: string;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const timeZone = useFormTimezone();
  const update = useUpdateSymptomEvent();
  const [intensity, setIntensity] = useState<number>(event.intensity);
  const [occurredAt, setOccurredAt] = useState(
    instantFieldValue(event.occurredAt, timeZone),
  );
  const [note, setNote] = useState(event.note ?? "");
  // The occurrence's illness link, loaded with it and editable like the rest
  // (#1237: the sheet used to carry no link at all, so an occurrence's
  // illness could be neither seen nor changed once logged).
  const [episodeId, setEpisodeId] = useState<string | null>(event.episodeId);
  const [error, setError] = useState<string | null>(null);
  const episodes = useIllnessEpisodes(true);
  const episodeOptions = linkableEpisodes(
    episodes.data ?? [],
    instantFromField(occurredAt, timeZone, event.occurredAt),
    event.episodeId,
  );
  const linkedEpisodeId = effectiveEpisodeId(episodeId, episodeOptions);
  // What the sheet showed when it opened. Only a change from that is sent, so
  // a link the list cannot show (a deleted episode, the list still loading)
  // is left alone rather than silently dropped.
  const initialEpisodeId = effectiveEpisodeId(event.episodeId, episodeOptions);
  const dirty =
    intensity !== event.intensity ||
    occurredAt !== instantFieldValue(event.occurredAt, timeZone) ||
    note !== (event.note ?? "") ||
    linkedEpisodeId !== initialEpisodeId;
  const low = t("symptoms.entry.anchorLow");
  const high = t("symptoms.entry.anchorHigh");

  async function handleSave() {
    setError(null);
    const at = instantFromField(occurredAt, timeZone, event.occurredAt);
    if (at === null) {
      setError(t("common.saveFailed"));
      return;
    }
    try {
      await update.mutateAsync({
        id: event.id,
        input: {
          intensity,
          occurredAt: at,
          note: note.trim() ? note.trim() : null,
          ...(linkedEpisodeId !== initialEpisodeId
            ? { episodeId: linkedEpisodeId }
            : {}),
        },
      });
      onClose();
    } catch (err) {
      setError(localizedApiError(err, t, "common.saveFailed"));
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      dirty={dirty}
      title={t("symptoms.section.editEventTitle", { symptom: label })}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSave} disabled={update.isPending}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <SliderField
          label={t("symptoms.entry.intensity")}
          value={intensity}
          onValueChange={setIntensity}
          min={SYMPTOM_INTENSITY_MIN}
          max={SYMPTOM_INTENSITY_MAX}
          step={1}
          lowAnchor={low}
          highAnchor={high}
          emptyLabel={t("symptoms.entry.intensityUnset")}
          valueText={t("symptoms.entry.intensityValueText", {
            value: intensity,
            max: SYMPTOM_INTENSITY_MAX,
            low,
            high,
          })}
        />
        <FieldGroup
          htmlFor="symptom-event-occurred-at"
          label={t("measurements.timestamp")}
        >
          <DateTimeField
            timeZone={timeZone}
            id="symptom-event-occurred-at"
            value={occurredAt}
            onChange={setOccurredAt}
            max={nowFieldValue(timeZone)}
            required
          />
        </FieldGroup>
        <EpisodeLinkField
          id="symptom-event-episode"
          value={linkedEpisodeId}
          onChange={setEpisodeId}
          options={episodeOptions}
        />
        <FieldGroup
          htmlFor="symptom-event-note"
          label={t("common.note")}
          optional
        >
          <Input
            id="symptom-event-note"
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={onEnterKey(() => {
              if (!update.isPending) void handleSave();
            })}
            autoCapitalize="sentences"
          />
        </FieldGroup>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}

export function EditSymptomDefinitionSheet({
  definition,
  onClose,
}: {
  definition: SymptomDefinitionDTO;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const update = useUpdateSymptomDefinition();
  const [label, setLabel] = useState(definition.label ?? "");
  const [icon, setIcon] = useState<string>(definition.icon ?? "Tag");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setError(null);
    const trimmed = label.trim();
    if (!trimmed) {
      setLabelError(t("symptoms.nameRequired"));
      return;
    }
    try {
      await update.mutateAsync({
        id: definition.id,
        input: { label: trimmed, icon },
      });
      onClose();
    } catch (err) {
      setError(localizedApiError(err, t, "common.saveFailed"));
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      dirty={
        label !== (definition.label ?? "") ||
        icon !== (definition.icon ?? "Tag")
      }
      title={t("symptoms.section.editSymptomTitle")}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSave} disabled={update.isPending}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FieldGroup
          htmlFor="symptom-definition-label"
          label={t("symptoms.nameLabel")}
          error={labelError}
        >
          <Input
            id="symptom-definition-label"
            value={label}
            maxLength={40}
            aria-invalid={labelError ? true : undefined}
            aria-describedby={
              labelError ? "symptom-definition-label-error" : undefined
            }
            onChange={(e) => {
              setLabel(e.target.value);
              setLabelError(null);
            }}
            onKeyDown={onEnterKey(() => {
              if (!update.isPending) void handleSave();
            })}
          />
        </FieldGroup>
        <div className="space-y-2">
          <Label>{t("symptoms.iconLabel")}</Label>
          <SymptomIconPicker
            value={icon}
            onChange={setIcon}
            label={t("symptoms.iconLabel")}
          />
        </div>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}
