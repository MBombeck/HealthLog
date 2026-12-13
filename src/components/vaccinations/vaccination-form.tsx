"use client";

/**
 * The dose capture and edit form.
 *
 * **A dose saves with a date and ONE identity arm — a catalogue pick OR the
 * person's own wording — and nothing else.** No required dose number, no
 * required batch code, no required practice. A required catalogue pick would
 * make a 1987 Impfpass line unloggable, which is the whole population this
 * feature exists for. The only thing that can block Save is a missing date or
 * neither identity arm.
 *
 * The identity arms are independent: picking a catalogue entry never
 * overwrites what the person typed, and typing never clears a pick. Either is
 * sufficient; both are allowed. Since v1.42 (#1005) the pick may also be one
 * of the record's own vaccine definitions, chosen in the same picker, and a
 * new definition can be added from it without leaving the form.
 *
 * Follows the encounter form's controlled-draft shape rather than a
 * form-library instance — the sibling surface this plan cites as its
 * precedent uses a draft, and the server's Zod schema is the validation
 * authority either way. The client guard is for the two properties a person
 * feels immediately: a date is present, and the vaccine is named somehow.
 */
import { useState } from "react";

import { DateField } from "@/components/ui/date-field";
import { FieldGroup } from "@/components/ui/field-group";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { PractitionerCombobox } from "@/components/encounters/practitioner-combobox";
import { EncounterSuggestionField } from "@/components/encounters/encounter-suggestion-field";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import type { Practitioner } from "@/hooks/use-practitioners";
import {
  useCustomVaccines,
  type CustomVaccine,
  type Vaccination,
  type VaccinationWriteBody,
} from "./use-vaccinations";
import { CatalogPicker } from "./catalog-picker";
import { CustomVaccineSheet } from "./custom-vaccine-sheet";
import { VaccinationDocumentPicker } from "./vaccination-document-picker";
import { dayKeyAsUtcMidnight, isCalendarDateKey } from "@/lib/tz/date-only";
import { InlineAction } from "@/components/ui/inline-action";

/** The seven anatomical sites, mirroring the Prisma `VaccinationSite` enum. */
export const VACCINATION_SITES = [
  "LEFT_ARM",
  "RIGHT_ARM",
  "LEFT_THIGH",
  "RIGHT_THIGH",
  "ORAL",
  "NASAL",
  "OTHER",
] as const;

export interface VaccinationDraft {
  /** `YYYY-MM-DD`, the `DateField` contract. */
  occurredAt: string;
  antigenSlug: string | null;
  /** One of the record's own vaccine definitions, or null. */
  customVaccineId: string | null;
  vaccineName: string;
  doseNumber: string;
  seriesDoses: string;
  lotNumber: string;
  /** `YYYY-MM-DD` or empty, the `DateField` contract. */
  lotExpiresOn: string;
  site: string;
  practitioner: Practitioner | null;
  encounterId: string | null;
  note: string;
  /**
   * The documents the person has chosen, or `null` for "untouched: whatever
   * the dose is filed against now". A dose opened from the list arrives
   * without its links (only the detail read carries them), and an empty array
   * here is sent as "unlink everything" — which is how editing a lot number
   * used to strip every page filed against the dose.
   */
  documentIds: string[] | null;
}

/** Today as a local `YYYY-MM-DD`, the DateField default and max. */
export function todayLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function emptyDraft(
  overrides?: Partial<VaccinationDraft>,
): VaccinationDraft {
  return {
    occurredAt: todayLocal(),
    antigenSlug: null,
    customVaccineId: null,
    vaccineName: "",
    doseNumber: "",
    seriesDoses: "",
    lotNumber: "",
    lotExpiresOn: "",
    site: "",
    practitioner: null,
    encounterId: null,
    note: "",
    documentIds: [],
    ...overrides,
  };
}

export function draftFromVaccination(row: Vaccination): VaccinationDraft {
  return {
    occurredAt: row.occurredAt.slice(0, 10),
    antigenSlug: row.antigenSlug,
    // A definition removed since stays unpicked: the picker cannot name it.
    customVaccineId: row.customVaccine ? row.customVaccineId : null,
    vaccineName: row.vaccineName ?? "",
    doseNumber: row.doseNumber?.toString() ?? "",
    seriesDoses: row.seriesDoses?.toString() ?? "",
    lotNumber: row.lotNumber ?? "",
    lotExpiresOn: row.lotExpiresOn ?? "",
    site: row.site ?? "",
    practitioner: row.practitioner,
    encounterId: row.encounter?.id ?? null,
    note: row.note ?? "",
    documentIds: row.documents ? row.documents.map((doc) => doc.id) : null,
  };
}

/** The day, at UTC midnight — an Impfpass carries dates, never times. */
export function draftInstant(day: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  if (!isCalendarDateKey(day)) return null;
  // Stored at UTC midnight by the column's own convention; every reader
  // takes the date part.
  return dayKeyAsUtcMidnight(day).toISOString();
}

/** Does the draft carry at least one identity arm? */
export function draftHasIdentity(draft: VaccinationDraft): boolean {
  return (
    draft.antigenSlug !== null ||
    draft.customVaccineId !== null ||
    draft.vaccineName.trim().length > 0
  );
}

function toInt(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  return Number.isNaN(n) ? null : n;
}

/** The body a draft becomes, empties turned into absences. Null when unsavable. */
export function draftToBody(
  draft: VaccinationDraft,
): VaccinationWriteBody | null {
  const occurredAt = draftInstant(draft.occurredAt);
  if (!occurredAt) return null;
  if (!draftHasIdentity(draft)) return null;
  return {
    occurredAt,
    antigenSlug: draft.antigenSlug,
    customVaccineId: draft.customVaccineId,
    vaccineName: draft.vaccineName.trim() || null,
    doseNumber: toInt(draft.doseNumber),
    seriesDoses: toInt(draft.seriesDoses),
    lotNumber: draft.lotNumber.trim() || null,
    lotExpiresOn: isCalendarDateKey(draft.lotExpiresOn)
      ? draft.lotExpiresOn
      : null,
    site: draft.site || null,
    practitionerId: draft.practitioner?.id ?? null,
    encounterId: draft.encounterId,
    note: draft.note.trim() || null,
    // Absent unless the person changed the links: the route reads a present
    // array as the whole new set.
    ...(draft.documentIds !== null ? { documentIds: draft.documentIds } : {}),
  };
}

export function VaccinationForm({
  draft,
  onChange,
  savedDocuments,
}: {
  draft: VaccinationDraft;
  onChange: (next: VaccinationDraft) => void;
  /**
   * What the dose is filed against on the server, for an edit: the ids, or
   * `pending` while the detail read runs, or `error` when it failed. A create
   * passes nothing and starts from an empty set.
   */
  savedDocuments?: {
    ids: string[] | null;
    /** The same links with the label and date the detail read carries. */
    links?: ReadonlyArray<{
      id: string;
      label: string | null;
      date: string | null;
    }>;
    pending: boolean;
    error: boolean;
    retry: () => void;
  };
}) {
  const { t } = useTranslations();
  const { user } = useAuth();
  const patch = (part: Partial<VaccinationDraft>) =>
    onChange({ ...draft, ...part });

  const [seriesOpen, setSeriesOpen] = useState(
    draft.doseNumber.length > 0 || draft.seriesDoses.length > 0,
  );
  const customs = useCustomVaccines();
  // The definition sheet, opened from the picker. Bumped `session` remounts
  // it so a second open starts empty.
  const [addingCustom, setAddingCustom] = useState(false);
  const [customSession, setCustomSession] = useState(0);

  const anchor = draftInstant(draft.occurredAt);

  return (
    <div className="space-y-4" data-slot="vaccination-form">
      <FieldGroup
        htmlFor="vaccination-occurred-at"
        label={t("vaccinations.form.date")}
      >
        <DateField
          id="vaccination-occurred-at"
          range="past"
          value={draft.occurredAt}
          onChange={(value) => patch({ occurredAt: value })}
          max={todayLocal()}
          required
          data-testid="vaccination-occurred-at"
        />
      </FieldGroup>

      <FieldGroup
        htmlFor="vaccination-catalog-trigger"
        label={t("vaccinations.form.catalogLabel")}
        hint={t("vaccinations.form.identityHint")}
      >
        <CatalogPicker
          value={draft.antigenSlug}
          // One change per pick, so the two arms never race over one draft.
          onChange={(slug) =>
            patch({ antigenSlug: slug, customVaccineId: null })
          }
          customValue={draft.customVaccineId}
          customs={customs.data ?? []}
          onCustomChange={(id) =>
            patch({ customVaccineId: id, antigenSlug: null })
          }
          onAddCustom={() => {
            setCustomSession((n) => n + 1);
            setAddingCustom(true);
          }}
        />
      </FieldGroup>

      <CustomVaccineSheet
        key={customSession}
        open={addingCustom}
        onOpenChange={setAddingCustom}
        customVaccine={null}
        onSaved={(saved: CustomVaccine) =>
          patch({ customVaccineId: saved.id, antigenSlug: null })
        }
      />

      <FieldGroup
        htmlFor="vaccination-free-text"
        label={t("vaccinations.form.freeTextLabel")}
      >
        <Input
          id="vaccination-free-text"
          value={draft.vaccineName}
          onChange={(event) => patch({ vaccineName: event.target.value })}
          placeholder={t("vaccinations.form.freeTextPlaceholder")}
          data-slot="vaccination-free-text"
        />
      </FieldGroup>

      {seriesOpen ? (
        <div className="grid grid-cols-2 gap-3">
          <FieldGroup
            htmlFor="vaccination-dose-number"
            label={t("vaccinations.form.doseNumber")}
          >
            <Input
              id="vaccination-dose-number"
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              value={draft.doseNumber}
              onChange={(event) => patch({ doseNumber: event.target.value })}
            />
          </FieldGroup>
          <FieldGroup
            htmlFor="vaccination-series-doses"
            label={t("vaccinations.form.seriesDoses")}
          >
            <Input
              id="vaccination-series-doses"
              type="number"
              inputMode="numeric"
              min={1}
              max={10}
              value={draft.seriesDoses}
              onChange={(event) => patch({ seriesDoses: event.target.value })}
            />
          </FieldGroup>
        </div>
      ) : (
        <InlineAction
          tone="muted"
          size="sm"
          data-slot="vaccination-series-reveal"
          onClick={() => setSeriesOpen(true)}
        >
          {t("vaccinations.form.seriesToggle")}
        </InlineAction>
      )}

      <BatchFields draft={draft} patch={patch} />

      <FieldGroup
        htmlFor="vaccination-site"
        label={t("vaccinations.form.site")}
      >
        <NativeSelect
          id="vaccination-site"
          value={draft.site}
          onChange={(event) => patch({ site: event.target.value })}
        >
          <option value="">{t("vaccinations.form.siteNone")}</option>
          {VACCINATION_SITES.map((site) => (
            <option key={site} value={site}>
              {t(`vaccinations.site.${site}`)}
            </option>
          ))}
        </NativeSelect>
      </FieldGroup>

      <FieldGroup
        htmlFor="vaccination-practitioner"
        label={t("vaccinations.form.practitioner")}
      >
        <PractitionerCombobox
          value={draft.practitioner?.id ?? null}
          selected={draft.practitioner}
          onChange={(next) => patch({ practitioner: next })}
        />
      </FieldGroup>

      <EncounterSuggestionField
        anchor={anchor}
        value={draft.encounterId}
        onChange={(id) => patch({ encounterId: id })}
        slot="vaccination-encounter-suggestion"
      />

      <FieldGroup
        htmlFor="vaccination-note"
        label={t("vaccinations.form.note")}
      >
        <Textarea
          id="vaccination-note"
          rows={2}
          value={draft.note}
          onChange={(event) => patch({ note: event.target.value })}
        />
      </FieldGroup>

      <VaccinationDocumentPicker
        enabled={user?.modules?.inboundDocuments === true}
        anchor={anchor}
        documentIds={draft.documentIds ?? savedDocuments?.ids ?? []}
        linkedDocuments={savedDocuments?.links}
        seedPending={
          draft.documentIds === null && (savedDocuments?.pending ?? false)
        }
        seedError={
          draft.documentIds === null && (savedDocuments?.error ?? false)
        }
        onRetrySeed={savedDocuments?.retry}
        onChange={(documentIds) => patch({ documentIds })}
      />
    </div>
  );
}

/** The batch code and its expiry date, side by side as the card prints them. */
function BatchFields({
  draft,
  patch,
}: {
  draft: VaccinationDraft;
  patch: (part: Partial<VaccinationDraft>) => void;
}) {
  const { t } = useTranslations();
  return (
    <div className="grid grid-cols-2 gap-3">
      <FieldGroup htmlFor="vaccination-lot" label={t("vaccinations.form.lot")}>
        <Input
          id="vaccination-lot"
          value={draft.lotNumber}
          onChange={(event) => patch({ lotNumber: event.target.value })}
        />
      </FieldGroup>
      <FieldGroup
        htmlFor="vaccination-lot-expires-on"
        label={t("vaccinations.form.lotExpiresOn")}
      >
        <DateField
          id="vaccination-lot-expires-on"
          range="span"
          value={draft.lotExpiresOn}
          onChange={(value) => patch({ lotExpiresOn: value })}
          data-testid="vaccination-lot-expires-on"
        />
      </FieldGroup>
    </div>
  );
}
