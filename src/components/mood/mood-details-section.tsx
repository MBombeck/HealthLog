"use client";

import { StickyNote } from "lucide-react";

import { CharCount } from "@/components/ui/char-count";
import { FieldGroup } from "@/components/ui/field-group";
import { Label } from "@/components/ui/label";
import { SheetSection, SheetSectionCount } from "@/components/ui/sheet-section";
import { Textarea } from "@/components/ui/textarea";
import { OptionChip } from "@/components/ui/option-chip";
import { useTranslations } from "@/lib/i18n/context";
// One catalogue for the chip strip and for every server-side reader of what it
// writes. Split apart, the write side gained a locale and the read side did
// not notice for four of them.
import { GLP1_SIDE_EFFECT_TAGS } from "@/lib/medications/glp1-side-effect-tags";

/** Note free-text limit: the server's own bound, shown as a counter. */
const NOTE_MAX_LENGTH = 500;

/**
 * "Note & details" of a new mood entry: the GLP-1 quick-tags and the note.
 * The badge counts whichever of these carry input.
 */
export function MoodDetailsSection({
  tagsInput,
  onTagsInputChange,
  note,
  onNoteChange,
}: {
  /** The free-text tags, comma separated. */
  tagsInput: string;
  onTagsInputChange: (next: string) => void;
  note: string;
  onNoteChange: (next: string) => void;
}) {
  const { t } = useTranslations();
  const detailsCount =
    tagsInput.split(",").filter((tag) => tag.trim()).length +
    (note.trim() ? 1 : 0);

  return (
    <SheetSection
      title={t("mood.sectionNoteDetails")}
      icon={<StickyNote />}
      summary={<SheetSectionCount count={detailsCount} />}
    >
      {/* A new entry takes tags from the picker only; the free-text
          field lives on in the edit dialog, for an entry that has some. */}
      <div className="space-y-2">
        {/* GLP-1 side-effect quick-tags. Tapping a chip appends the
        localised label to the free-text tag list. The catalogue is
        shared with the server-side matcher, which indexes every shipped
        locale's label back to the chip's key — so what a chip writes is
        what the timeline, the Coach snapshot and the doctor report
        count, in all six languages. */}
        <div className="space-y-1.5 pt-1">
          <p className="text-muted-foreground text-xs">
            {t("medications.sideEffects.section")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {GLP1_SIDE_EFFECT_TAGS.map(({ key, labelKey }) => {
              const label = t(labelKey);
              const tags = tagsInput
                .split(",")
                .map((p) => p.trim().toLowerCase());
              const isActive = tags.includes(label.toLowerCase());
              return (
                <OptionChip
                  key={key}
                  selected={isActive}
                  onClick={() => {
                    if (isActive) {
                      const next = tagsInput
                        .split(",")
                        .map((p) => p.trim())
                        .filter((p) => p.toLowerCase() !== label.toLowerCase());
                      onTagsInputChange(next.join(", "));
                    } else {
                      const next = tagsInput.trim()
                        ? `${tagsInput.replace(/[,\s]+$/, "")}, ${label}`
                        : label;
                      onTagsInputChange(next);
                    }
                  }}
                >
                  {label}
                </OptionChip>
              );
            })}
          </div>
        </div>
      </div>

      {/* The free-text note. */}
      <FieldGroup
        htmlFor="mood-note"
        label={t("common.note")}
        optional
        labelAccessory={
          /* A character counter so the `maxLength` cap no
          longer truncates silently; destructive at the limit. */
          <CharCount
            inline
            data-testid="mood-note-counter"
            used={note.length}
            max={NOTE_MAX_LENGTH}
          />
        }
      >
        <Textarea
          id="mood-note"
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          placeholder={t("mood.notePlaceholder")}
          maxLength={NOTE_MAX_LENGTH}
          rows={3}
        />
      </FieldGroup>
    </SheetSection>
  );
}

/** The note of an entry being edited: an open field, not a section. */
export function MoodEditNoteField({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const { t } = useTranslations();
  return (
    <div className="space-y-2">
      <Label htmlFor="edit-mood-note" optional>
        {t("common.note")}
      </Label>
      <Textarea
        id="edit-mood-note"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("mood.notePlaceholder")}
        maxLength={NOTE_MAX_LENGTH}
        rows={3}
      />
    </div>
  );
}
