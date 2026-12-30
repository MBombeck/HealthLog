import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * One answer among several, drawn as a pill: a symptom, a mood tag, a seizure
 * type, a side effect. Tapping it chooses it, tapping it again usually takes
 * the answer back; the caller decides.
 *
 * `role` names the group's semantics. Without one the chip is a toggle button
 * (`aria-pressed`); inside a `radiogroup` or a group of checkboxes it is
 * `radio` or `checkbox` (`aria-checked`). The look is the same in all three.
 *
 * For a choice on one track (a range, a view) use `Segmented`; for a label
 * that cannot be tapped use `TagChip`.
 */
export function OptionChip({
  selected,
  role,
  dashed = false,
  className,
  ...props
}: Omit<React.ComponentProps<"button">, "role" | "type"> & {
  /** Left out on a chip that is an action ("Add symptom"), not an answer. */
  selected?: boolean;
  role?: "radio" | "checkbox";
  /** The chip that adds an answer of the person's own. */
  dashed?: boolean;
}) {
  return (
    <button
      type="button"
      data-slot="option-chip"
      role={role}
      aria-checked={role ? selected : undefined}
      aria-pressed={role ? undefined : selected}
      className={cn(
        "focus-visible:ring-ring/50 desk:min-h-8 inline-flex min-h-11 items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors outline-none focus-visible:ring-2 disabled:opacity-50 motion-reduce:transition-none",
        selected
          ? "border-primary bg-primary/10 text-foreground"
          : "border-border text-foreground hover:bg-accent",
        dashed && "text-muted-foreground hover:text-foreground border-dashed",
        className,
      )}
      {...props}
    />
  );
}
