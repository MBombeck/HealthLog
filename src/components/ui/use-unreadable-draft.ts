"use client";

import { useEffect, useState, type RefObject } from "react";

/** Where a save acts on the field: its sheet or dialog, its form, its card. */
const AROUND = '[role="dialog"], form, [data-slot="card"]';

/** Where a sheet, a dialog and a settings card keep the button that saves. */
const ACTIONS =
  '[data-slot$="-footer"] [data-variant="default"], [data-slot="settings-card-actions"] [data-variant="default"]';

/**
 * A date or a time the field cannot read stays as it was typed. The field used
 * to put its last value back without a word, so "31.11." became today and was
 * saved as today.
 *
 * While the draft is unreadable the field is invalid, and a click on the
 * button that would save it goes to the field instead, with `message`. That
 * covers the forms as much as the sheets that save on a click, so no form has
 * to know. A new `value` from outside takes the draft's place.
 */
export function useUnreadableDraft(
  inputRef: RefObject<HTMLInputElement | null>,
  value: string | undefined,
  message: string,
) {
  const [typed, setTyped] = useState<string | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [seenValue, setSeenValue] = useState(value);
  if (value !== seenValue) {
    setSeenValue(value);
    if (unreadable) {
      setTyped(null);
      setUnreadable(false);
    }
  }

  useEffect(() => {
    const input = inputRef.current;
    if (!input || !unreadable) return;
    input.setCustomValidity(message);
    function holdSave(event: MouseEvent) {
      const button =
        event.target instanceof Element && event.target.closest("button");
      if (!button || !input?.closest(AROUND)?.contains(button)) return;
      const submits = button.form !== null && button.type === "submit";
      if (!submits && !button.matches(ACTIONS)) return;
      event.preventDefault();
      event.stopPropagation();
      input.reportValidity();
    }
    document.addEventListener("click", holdSave, true);
    return () => {
      input.setCustomValidity("");
      document.removeEventListener("click", holdSave, true);
    };
  }, [inputRef, unreadable, message]);

  return {
    /** What stands in the field instead of the formatted value, if anything. */
    typed,
    unreadable,
    type(text: string) {
      setTyped(text);
      setUnreadable(false);
    },
    refuse: () => setUnreadable(true),
    /** The field took a value: the draft is done. */
    settle() {
      setTyped(null);
      setUnreadable(false);
    },
  };
}
