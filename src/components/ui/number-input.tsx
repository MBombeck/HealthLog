"use client";

import { useState, type ComponentProps } from "react";

import { Input } from "@/components/ui/input";
import { useTranslations } from "@/lib/i18n/context";
import {
  formatDecimalEntry,
  readOptionalDecimal,
} from "@/lib/measurements/entry-units";

/**
 * An input whose value is a number, for a form that holds the number itself.
 *
 * The field keeps what is being typed as text. Bound straight to the parsed
 * number it could not be typed into: "1." became 1 on its way to "1.08", a
 * decimal comma emptied it, and "7" could not be deleted to make room for
 * "14". It reads and writes the reader's own decimal mark.
 *
 * `onValue` gets every number inside `min` and `max`, and `null` for an
 * emptied field. Text that is not one is marked invalid and not reported,
 * unless the form asks through `onUnreadable`. Leaving the field puts the
 * committed number back; a form that took the unreadable text as `NaN` keeps
 * it on screen beside its error.
 *
 * Give a range only where the field may put the old number back by itself. A
 * form with a Save beside the field leaves it out and lets the save refuse the
 * number: otherwise "1000" typed under a limit of 480 is saved as the 100 it
 * passed through, or as the old number, and reported as done.
 */
export function NumberInput({
  value,
  onValue,
  onUnreadable,
  min = -Infinity,
  max = Infinity,
  whole = false,
  "aria-invalid": ariaInvalid,
  ...props
}: Omit<
  ComponentProps<typeof Input>,
  "value" | "onChange" | "onBlur" | "type" | "min" | "max" | "inputMode"
> & {
  value: number | null;
  onValue: (value: number | null) => void;
  onUnreadable?: () => void;
  min?: number;
  max?: number;
  /** Whole numbers only. */
  whole?: boolean;
}) {
  const { locale } = useTranslations();
  const [draft, setDraft] = useState<string | null>(null);

  /** The number `text` holds, `null` for none, `undefined` for not a valid one. */
  function read(text: string): number | null | undefined {
    const parsed = readOptionalDecimal(text, locale, { whole });
    if (parsed === undefined || parsed === null) return parsed;
    const inRange = parsed >= min && parsed <= max;
    return inRange && (!whole || Number.isInteger(parsed)) ? parsed : undefined;
  }

  const committed =
    value === null || Number.isNaN(value)
      ? ""
      : formatDecimalEntry(value, locale);

  return (
    <Input
      {...props}
      type="text"
      inputMode={whole ? "numeric" : "decimal"}
      value={draft ?? committed}
      aria-invalid={
        ariaInvalid ||
        (draft !== null && read(draft) === undefined) ||
        undefined
      }
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = read(text);
        if (parsed === undefined) onUnreadable?.();
        else onValue(parsed);
      }}
      onBlur={() => {
        if (value === null || !Number.isNaN(value)) setDraft(null);
      }}
    />
  );
}
