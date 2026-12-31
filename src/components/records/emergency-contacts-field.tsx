"use client";

import { useRef, useState } from "react";
import { Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field-group";
import { Input } from "@/components/ui/input";
import {
  EMPTY_CONTACT,
  formatContacts,
  parseContacts,
  type ContactFields,
  type ContactLine,
} from "@/lib/emergency-card/contact-lines";
import { useTranslations } from "@/lib/i18n/context";
import { EMERGENCY_CONTACTS_MAX } from "@/lib/validations/emergency-profile";

/**
 * The emergency contacts as rows of name, relation and phone. The value stays
 * the one stored text (`contact-lines.ts`), so what was typed as free text
 * keeps its wording until somebody edits that contact.
 */
export function EmergencyContactsField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const { t } = useTranslations();
  const listRef = useRef<HTMLFieldSetElement>(null);
  const [edited, setEdited] = useState<ContactLine[] | null>(null);
  // The rows being typed hold as long as they say what the value says; a
  // value from elsewhere (loaded, saved, edited on another device) is read
  // anew.
  const parsed = parseContacts(value);
  const known = edited && formatContacts(edited).trim() === value.trim();
  const rows = known ? edited : parsed;
  const shown = rows.length > 0 ? rows : [EMPTY_CONTACT];
  const room = Math.max(0, EMERGENCY_CONTACTS_MAX - value.length - 5);

  const commit = (next: ContactLine[]) => {
    setEdited(next);
    onChange(formatContacts(next));
  };
  const edit = (index: number, patch: Partial<ContactFields>) =>
    commit(
      shown.map((row, i) =>
        i === index ? { ...row, ...patch, stored: null } : row,
      ),
    );
  const focus = (selector: string) =>
    requestAnimationFrame(() => {
      const found = listRef.current?.querySelectorAll<HTMLElement>(selector);
      found?.[found.length - 1]?.focus();
    });

  const field = (
    index: number,
    key: keyof ContactFields,
    label: string,
    type: "text" | "tel" = "text",
    className?: string,
  ) => {
    const id = `emergency-contact-${index}-${key}`;
    return (
      <FieldGroup htmlFor={id} label={label} className={className}>
        <Input
          id={id}
          type={type}
          autoComplete="off"
          value={shown[index][key]}
          maxLength={shown[index][key].length + room}
          disabled={disabled}
          onChange={(event) => edit(index, { [key]: event.target.value })}
        />
      </FieldGroup>
    );
  };

  return (
    <fieldset
      ref={listRef}
      className="min-w-0 space-y-4"
      data-slot="emergency-contacts"
    >
      <legend className="text-sm font-semibold">
        {t("records.emergency.contacts")}
      </legend>
      {shown.map((_, index) => (
        <div
          key={index}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 border-t pt-4 first-of-type:border-t-0 first-of-type:pt-0 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]"
          data-slot="emergency-contact"
        >
          {field(index, "name", t("emergencyCard.name"))}
          {/* Side by side as long as a number fits; under each other at
              large text. The remove button stays beside the name. */}
          <div className="order-3 col-span-2 flex flex-wrap gap-3 md:order-2 md:col-span-1">
            {field(
              index,
              "relation",
              t("records.emergency.contactRelation"),
              "text",
              "min-w-0 flex-[2_1_7rem]",
            )}
            {field(
              index,
              "phone",
              t("practitioners.phone"),
              "tel",
              "min-w-0 flex-[3_1_11rem]",
            )}
          </div>
          {rows.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="order-2 md:order-3"
              disabled={disabled}
              aria-label={t("records.emergency.contactRemove")}
              onClick={() => {
                commit(rows.filter((__, i) => i !== index));
                focus('[data-slot="emergency-contact-add"]');
              }}
            >
              <X className="size-4" aria-hidden />
            </Button>
          ) : null}
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || rows.length === 0}
        data-slot="emergency-contact-add"
        onClick={() => {
          commit([...rows, EMPTY_CONTACT]);
          focus('input[id$="-name"]');
        }}
      >
        <Plus className="size-4" aria-hidden />
        {t("records.emergency.contactAdd")}
      </Button>
    </fieldset>
  );
}
