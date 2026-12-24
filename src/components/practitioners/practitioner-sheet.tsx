"use client";

/**
 * Add or correct one address-book entry.
 *
 * Six plaintext-ish fields and one encrypted note. A name or a practice is
 * the only requirement, for the same reason the visit only requires a date: a
 * person typing a practice into a form after a doctor's appointment should not
 * be stopped by a phone number they do not have to hand. A clinic with no one
 * named (a vaccination centre) is saved under the practice as its name, so it
 * is not typed twice and every reader keeps the one name it shows (#1116).
 *
 * Reachable two ways — from the address-book page and nested inside the visit
 * form's picker — so it owns no navigation of its own and reports what it
 * created back to whoever opened it.
 *
 * The practice and specialty fields offer what the address book already holds
 * (the browser's `datalist`, like the body-site field), so a practice is not
 * typed twice. Picking a known practice fills its address and phone into the
 * fields still empty; nothing typed is overwritten.
 */
import { useId, useState } from "react";
import { Trash2 } from "lucide-react";
import { showErrorToast } from "@/lib/errors/error-toast";

import { ActionMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { FieldGroup } from "@/components/ui/field-group";
import { Input } from "@/components/ui/input";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { Textarea } from "@/components/ui/textarea";
import { localizedApiError } from "@/lib/api/localized-error";
import { useTranslations } from "@/lib/i18n/context";
import {
  usePractitionerMutations,
  usePractitionerSuggestions,
  type Practitioner,
  type PractitionerWriteBody,
} from "@/hooks/use-practitioners";
import type { PracticeSuggestion } from "@/lib/practitioners/suggestions";

export interface Draft {
  name: string;
  specialty: string;
  practice: string;
  location: string;
  phone: string;
  note: string;
}

const EMPTY: Draft = {
  name: "",
  specialty: "",
  practice: "",
  location: "",
  phone: "",
  note: "",
};

/**
 * The draft after the practice field changed: a known practice fills its
 * address and phone into the fields still empty.
 */
export function withPractice(
  prev: Draft,
  practice: string,
  known: readonly PracticeSuggestion[],
): Draft {
  const key = practice.trim().toLowerCase();
  const match = key
    ? known.find((entry) => entry.practice.toLowerCase() === key)
    : undefined;
  return {
    ...prev,
    practice,
    location: prev.location.trim()
      ? prev.location
      : (match?.location ?? prev.location),
    phone: prev.phone.trim() ? prev.phone : (match?.phone ?? prev.phone),
  };
}

function draftFrom(row: Practitioner | null): Draft {
  if (!row) return EMPTY;
  return {
    name: row.name,
    specialty: row.specialty ?? "",
    practice: row.practice ?? "",
    location: row.location ?? "",
    phone: row.phone ?? "",
    note: row.note ?? "",
  };
}

/** An empty field clears the column rather than writing an empty string. */
function orNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * The body a draft saves as, or `null` when it names nothing to save under.
 * Without a person's name the practice becomes the name and is not repeated
 * beside it.
 */
export function practitionerBody(draft: Draft): PractitionerWriteBody | null {
  const name = draft.name.trim();
  const practice = orNull(draft.practice);
  if (!name && !practice) return null;
  return {
    name: name || (practice ?? ""),
    specialty: orNull(draft.specialty),
    practice: name ? practice : null,
    location: orNull(draft.location),
    phone: orNull(draft.phone),
    note: orNull(draft.note),
  };
}

export function PractitionerSheet({
  open,
  onOpenChange,
  practitioner,
  onSaved,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` creates; a row edits it. */
  practitioner: Practitioner | null;
  onSaved?: (row: Practitioner) => void;
  /** The address book's delete, in the sheet's "..."; asks first. */
  onDelete?: (row: Practitioner) => void;
}) {
  const { t } = useTranslations();
  const { create, update } = usePractitionerMutations();
  // Seeded once, at mount. The caller varies this component's `key` on every
  // open, so a second edit never shows the first one's values and a create
  // after an edit starts empty — without an effect that copies props into
  // state and briefly renders the stale pair.
  const [seed] = useState<Draft>(() => draftFrom(practitioner));
  const [draft, setDraft] = useState<Draft>(seed);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const suggestions = usePractitionerSuggestions(open).data;
  const practices = suggestions?.practices ?? [];
  const specialties = suggestions?.specialties ?? [];

  const pending = create.isPending || update.isPending;
  const body = practitionerBody(draft);
  const nameRequired = draft.practice.trim().length === 0;

  const submit = async () => {
    if (!body) return;
    try {
      const saved = practitioner
        ? await update.mutateAsync({ id: practitioner.id, body })
        : await create.mutateAsync(body);
      onSaved?.(saved);
      onOpenChange(false);
    } catch (err) {
      const message = localizedApiError(err, t, "practitioners.saveFailed");
      setError(message);
      showErrorToast(message, { cause: err });
    }
  };

  const field = (key: keyof Draft) => ({
    value: draft[key],
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => setDraft((prev) => ({ ...prev, [key]: event.target.value })),
  });

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      dirty={JSON.stringify(draft) !== JSON.stringify(seed)}
      title={t(
        practitioner ? "practitioners.editTitle" : "practitioners.createTitle",
      )}
      description={t("practitioners.formDescription")}
      footer={
        <>
          {practitioner && onDelete ? (
            <ActionMenu disabled={pending} slot="practitioner-more">
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => onDelete(practitioner)}
              >
                <Trash2 aria-hidden="true" />
                {t("common.delete")}
              </DropdownMenuItem>
            </ActionMenu>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!body || pending}
            onClick={() => void submit()}
            data-slot="practitioner-save"
            className="min-h-11"
          >
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-slot="practitioner-form">
        <FieldGroup htmlFor="practitioner-name" label={t("practitioners.name")}>
          <Input
            id="practitioner-name"
            required={nameRequired}
            aria-required={nameRequired}
            autoComplete="off"
            {...field("name")}
          />
        </FieldGroup>

        <FieldGroup
          htmlFor="practitioner-specialty"
          label={t("practitioners.specialty")}
        >
          <Input
            id="practitioner-specialty"
            autoComplete="off"
            list={specialties.length > 0 ? `${listId}-specialties` : undefined}
            {...field("specialty")}
          />
          {specialties.length > 0 ? (
            <datalist
              id={`${listId}-specialties`}
              data-slot="practitioner-specialty-suggestions"
            >
              {specialties.map((specialty) => (
                <option key={specialty} value={specialty} />
              ))}
            </datalist>
          ) : null}
        </FieldGroup>

        <FieldGroup
          htmlFor="practitioner-practice"
          label={t("practitioners.practice")}
        >
          <Input
            id="practitioner-practice"
            autoComplete="off"
            list={practices.length > 0 ? `${listId}-practices` : undefined}
            value={draft.practice}
            onChange={(event) => {
              const practice = event.target.value;
              setDraft((prev) => withPractice(prev, practice, practices));
            }}
          />
          {practices.length > 0 ? (
            <datalist
              id={`${listId}-practices`}
              data-slot="practitioner-practice-suggestions"
            >
              {practices.map((entry) => (
                <option key={entry.practice} value={entry.practice} />
              ))}
            </datalist>
          ) : null}
        </FieldGroup>

        <FieldGroup
          htmlFor="practitioner-location"
          label={t("practitioners.location")}
        >
          <Input id="practitioner-location" {...field("location")} />
        </FieldGroup>

        <FieldGroup
          htmlFor="practitioner-phone"
          label={t("practitioners.phone")}
        >
          <Input id="practitioner-phone" type="tel" {...field("phone")} />
        </FieldGroup>

        <FieldGroup
          htmlFor="practitioner-note"
          label={t("practitioners.note")}
          hint={t("practitioners.noteHint")}
        >
          <Textarea id="practitioner-note" rows={3} {...field("note")} />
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
