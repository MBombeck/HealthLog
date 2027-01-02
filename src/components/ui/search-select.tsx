"use client";

/**
 * One choice out of a list too long for a dropdown: a field-sized trigger, a
 * search on top of the list, groups under quiet headings, and an optional
 * last entry for what the list does not have.
 *
 * The caller owns the search: a static list filters in memory, an address book
 * asks the server. `term` is therefore controlled, and `onOpenChange` lets a
 * caller read only while the list is open.
 */
import { Check, ChevronsUpDown, Plus, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface SearchSelectOption {
  id: string;
  label: string;
  /** A second, quieter line. */
  meta?: string;
}

export interface SearchSelectGroup {
  heading?: string;
  options: readonly SearchSelectOption[];
  /** Overrides the option's `data-slot`, to tell two groups apart. */
  optionSlot?: string;
  onSelect: (id: string) => void;
}

export function SearchSelect({
  slot,
  id,
  label,
  value,
  selected,
  placeholder,
  term,
  onTermChange,
  searchLabel,
  emptyLabel,
  groups,
  pending = false,
  onOpenChange,
  onClear,
  clearLabel,
  action,
  disabled,
}: {
  /** `data-slot` stem: `-trigger`, `-search` and `-option` follow it. */
  slot: string;
  /** Defaults to `slot`; set it when a page holds several. */
  id?: string;
  /**
   * The field's name. `role="combobox"` takes no name from its content, so the
   * trigger needs it even under a visible label.
   */
  label: string;
  /** The chosen option's id. */
  value: string | null;
  /** The chosen option's text, or null to show `placeholder`. */
  selected: string | null;
  placeholder?: string;
  term: string;
  onTermChange: (next: string) => void;
  searchLabel: string;
  emptyLabel: string;
  groups: readonly SearchSelectGroup[];
  pending?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shows an X beside the trigger while something is chosen. */
  onClear?: () => void;
  clearLabel?: string;
  /** The last entry, for what the list does not have. */
  action?: { label: string; slot?: string; onSelect: () => void };
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  const shown = groups.filter((group) => group.options.length > 0);

  return (
    <div className="flex items-center gap-2">
      <Popover open={open} onOpenChange={change}>
        <PopoverTrigger asChild>
          <Button
            id={id ?? slot}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={label}
            disabled={disabled}
            data-slot={`${slot}-trigger`}
            // The height of the fields beside it.
            className="h-11 min-w-0 flex-1 justify-between px-3 font-normal sm:h-(--control-h)"
          >
            <span
              className={cn(
                "truncate",
                selected === null ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {selected ?? placeholder}
            </span>
            <ChevronsUpDown
              className="size-4 shrink-0 opacity-50"
              aria-hidden
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) max-w-none p-2">
          <Input
            value={term}
            onChange={(event) => onTermChange(event.target.value)}
            placeholder={searchLabel}
            aria-label={searchLabel}
            data-slot={`${slot}-search`}
          />
          <div className="mt-2 max-h-56 space-y-1 overflow-y-auto overscroll-contain">
            {pending ? (
              <Skeleton className="h-9 w-full rounded-md" />
            ) : shown.length === 0 ? (
              <p className="text-muted-foreground px-2 py-3 text-sm">
                {emptyLabel}
              </p>
            ) : (
              shown.map((group, index) => (
                <div
                  key={group.optionSlot ?? index}
                  role="group"
                  aria-label={group.heading}
                  className="space-y-1"
                >
                  {group.heading ? (
                    <p
                      aria-hidden
                      className="text-muted-foreground px-2 pt-1 text-xs font-medium"
                    >
                      {group.heading}
                    </p>
                  ) : null}
                  {group.options.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={option.id === value}
                      data-slot={group.optionSlot ?? `${slot}-option`}
                      data-option-id={option.id}
                      onClick={() => {
                        group.onSelect(option.id);
                        change(false);
                      }}
                      className="hover:bg-muted/60 flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm"
                    >
                      <Check
                        className={cn(
                          "size-4 shrink-0",
                          option.id === value ? "opacity-100" : "opacity-0",
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span className="text-foreground block truncate">
                          {option.label}
                        </span>
                        {option.meta ? (
                          <span className="text-muted-foreground block truncate text-xs">
                            {option.meta}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
          {action ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 min-h-11 w-full justify-start"
              data-slot={action.slot}
              onClick={() => {
                change(false);
                action.onSelect();
              }}
            >
              <Plus className="size-4" aria-hidden />
              {action.label}
            </Button>
          ) : null}
        </PopoverContent>
      </Popover>

      {onClear && selected !== null ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 sm:size-(--control-h)"
          aria-label={clearLabel}
          onClick={onClear}
        >
          <X className="size-4" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}
