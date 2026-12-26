"use client";

/**
 * The practice picker on the visit form.
 *
 * A combobox rather than a select, because the address book grows past the
 * length a dropdown reads well at and a person types the first three letters
 * of a practice name faster than they scroll to it. The search runs in SQL over
 * the two plaintext columns — that is why they are plaintext.
 *
 * "Add new" opens a nested sheet rather than navigating away. A person filling
 * a half-finished visit form who is sent to another page to add a doctor comes
 * back to an empty form, so the affordance that looks helpful is the one that
 * loses their work.
 *
 * The field is OPTIONAL and says so: a person can log "the emergency room on
 * the 3rd" before they know whose name was on the door.
 */
import { useState } from "react";

import { SearchSelect } from "@/components/ui/search-select";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { usePractitioners, type Practitioner } from "@/hooks/use-practitioners";
import { useTranslations } from "@/lib/i18n/context";
import { PractitionerSheet } from "@/components/practitioners/practitioner-sheet";

export function PractitionerCombobox({
  value,
  onChange,
  /** The already-resolved entry, so the closed trigger names it without a read. */
  selected,
  disabled,
  label,
  slot = "encounter-practitioner",
}: {
  value: string | null;
  onChange: (next: Practitioner | null) => void;
  selected: Practitioner | null;
  disabled?: boolean;
  /** The field's name, when a form holds more than one of these. */
  label?: string;
  slot?: string;
}) {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [adding, setAdding] = useState(false);
  // Bumped on each open so the nested sheet remounts empty rather than showing
  // whatever the last attempt left in it.
  const [session, setSession] = useState(0);
  const debounced = useDebouncedValue(term, 250);

  const list = usePractitioners(debounced, open);
  const rows = list.data ?? [];

  return (
    <>
      <SearchSelect
        slot={slot}
        label={label ?? t("encounters.form.practitioner")}
        value={value}
        selected={selected?.name ?? null}
        placeholder={t("encounters.form.practitionerNone")}
        term={term}
        onTermChange={setTerm}
        searchLabel={t("encounters.form.practitionerSearch")}
        emptyLabel={t("encounters.form.practitionerNoMatch")}
        pending={list.isPending}
        onOpenChange={setOpen}
        groups={[
          {
            options: rows.map((row) => ({
              id: row.id,
              label: row.name,
              meta: [row.practice, row.specialty].filter(Boolean).join(", "),
            })),
            onSelect: (id) =>
              onChange(rows.find((row) => row.id === id) ?? null),
          },
        ]}
        onClear={() => onChange(null)}
        clearLabel={t("encounters.form.practitionerClear")}
        action={{
          label: t("encounters.form.practitionerAdd"),
          onSelect: () => {
            setAdding(true);
            setSession((n) => n + 1);
          },
        }}
        disabled={disabled}
      />

      {/* Nested, so the half-filled visit form behind it stays mounted. */}
      <PractitionerSheet
        key={session}
        open={adding}
        onOpenChange={setAdding}
        practitioner={null}
        onSaved={(created) => onChange(created)}
      />
    </>
  );
}
