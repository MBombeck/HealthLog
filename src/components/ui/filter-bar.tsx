"use client";

import * as React from "react";
import { ChevronDown, Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
} from "@/components/ui/select";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

/**
 * v1.16.1 — unified filter rail for data lists.
 *
 * One filter language for every list surface (measurements, mood, …)
 * instead of the per-page rows of large labelled Selects + date inputs
 * that had drifted apart. The grammar:
 *
 *   [Suche] [Zeitraum] [Typ] [Quelle] … [Zurücksetzen]   [count]
 *
 * - Each dimension renders as ONE compact pill that is trigger and
 *   active-filter chip at once: inactive it shows just the dimension
 *   name ("Typ"), active it shows `Name: Wert`, picks up the primary
 *   accent, and grows a removable ✕. No second chip row, no duplicated
 *   state.
 * - Canonical order at the call sites: date range, type, source —
 *   surface-specific dimensions append after.
 * - The list's search is `FilterBarSearch` in the `search` slot: full width
 *   above the pills on a phone, a fixed width before them from `sm`. A page
 *   whose only filter is the search uses `FilterBarSearch` alone. It is the
 *   one search field over a list (`list-furniture-guard.test.ts`).
 * - Reset appears only while at least one dimension is active.
 * - No leading filter glyph: it named the group and did nothing, and the
 *   pills say what they are by themselves.
 * - A "manage X" action belongs to X's own menu (`FilterBarSelect`
 *   `action`), last and behind a divider, never as a button beside it.
 * - Mobile (< sm): the rail is a horizontal scroll row (hidden
 *   scrollbar, edge-bleed) so pills never wrap into a tall block; the
 *   result count drops onto its own line.
 * - Purely presentational: filter state, query keys and fetching stay
 *   in the owning page/component — this file only renders the controls.
 *
 * A11y: every pill is named by what it shows ("Label" or "Label: value"),
 * so the accessible name always contains the visible text (WCAG 2.5.3); an
 * `aria-label` of the bare dimension dropped the value once a filter was
 * set. The select pill spells that name out (a combobox takes none from
 * its content), the popover pills take it from their content. The per-pill
 * clear button carries `dataList.clearFilter` with the dimension name; touch
 * targets follow the dense-surface idiom (`min-h-11 sm:min-h-9`,
 * ui-guidelines §5).
 */

/** Shared pill chrome — trigger and chip in one element. */
const PILL_CLASSES =
  "border-border bg-card text-foreground inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm whitespace-nowrap shadow-xs transition-all duration-150 ease-out sm:min-h-9 h-auto py-1";
const PILL_ACTIVE_CLASSES = "border-primary/40 bg-primary/10";

function ClearPillButton({
  label,
  onClear,
}: {
  label: string;
  onClear: () => void;
}) {
  const { t } = useTranslations();
  return (
    <button
      type="button"
      aria-label={t("dataList.clearFilter", { label })}
      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-full outline-none focus-visible:ring-[3px]"
      onClick={onClear}
    >
      <X className="size-3.5" aria-hidden="true" />
    </button>
  );
}

export function FilterBar({
  isFiltered,
  onReset,
  total,
  count,
  action,
  search,
  children,
}: {
  /** True when at least one dimension is active — shows the reset button. */
  isFiltered: boolean;
  /** Clears every dimension back to its default. */
  onReset: () => void;
  /**
   * How many records the list holds under the current filter, when known.
   * Zero with no filter active means there is nothing to filter: the bar does
   * not render. Zero under a filter keeps the pills (to reset them) and drops
   * the count, so no "0" is ever shown (`src/lib/data/shown.ts`).
   */
  total?: number;
  /** Result count node (already translated/formatted by the caller). */
  count?: React.ReactNode;
  /** The list's own "⋯" (select, …), at the end of the count's line. */
  action?: React.ReactNode;
  /** The list's `FilterBarSearch`, before the pills. */
  search?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { t } = useTranslations();
  if (total === 0 && !isFiltered) return null;
  const shownCount = total === 0 ? null : count;
  const bar = (
    <div
      data-slot="filter-bar"
      className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
    >
      {/* Pill rail — horizontal scroll row below `sm` (hidden scrollbar,
          edge-bleed so the row scrolls to the screen edge, and a fade at the
          right edge so a pill cut off there reads as "scroll for more"),
          wrapping flex row on desktop. */}
      <div className="-mx-4 flex [scrollbar-width:none] items-center gap-2 overflow-x-auto px-4 max-sm:mask-r-from-90% sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden">
        {children}
        {isFiltered && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-foreground min-h-11 shrink-0 rounded-full sm:min-h-9"
            onClick={onReset}
          >
            {t("dataList.resetFilters")}
          </Button>
        )}
      </div>
      {/* A polite status, so a list that filters while you type says how
          many results are left, not only when none are. `ml-auto` keeps it
          on the container's right edge when the pills wrap and it drops to
          a line of its own. */}
      {shownCount != null || action ? (
        <div className="flex items-center justify-between gap-2 sm:ml-auto">
          {shownCount != null ? (
            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="text-muted-foreground text-sm tabular-nums"
            >
              {shownCount}
            </span>
          ) : null}
          {action}
        </div>
      ) : null}
    </div>
  );
  if (!search) return bar;
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
      <div className="w-full sm:w-56 sm:shrink-0">{search}</div>
      <div className="min-w-0 sm:flex-1">{bar}</div>
    </div>
  );
}

/**
 * The search field over a list: a leading magnifier, the field, and a clear
 * button once there is text (focus stays in the field). `shortcut` names the
 * page's `/` key on the field and shows it as a hint from `sm` while empty;
 * the key handler itself stays with the page.
 */
export function FilterBarSearch({
  value,
  onChange,
  label,
  placeholder,
  inputRef,
  shortcut = false,
  id,
  slot,
  maxLength,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The field's accessible name. */
  label: string;
  placeholder: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  shortcut?: boolean;
  id?: string;
  slot?: string;
  maxLength?: number;
}) {
  const { t } = useTranslations();
  const ownRef = React.useRef<HTMLInputElement | null>(null);
  const ref = inputRef ?? ownRef;
  return (
    <div className="relative w-full">
      <Search
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
        aria-hidden="true"
      />
      <Input
        ref={ref}
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        aria-keyshortcuts={shortcut ? "/" : undefined}
        autoComplete="off"
        maxLength={maxLength}
        data-slot={slot}
        className="w-full min-w-0 pr-11 pl-9 [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value === "" ? (
        shortcut ? (
          <kbd
            aria-hidden="true"
            className="border-border text-muted-foreground pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 rounded border px-1.5 font-mono text-xs sm:inline-block"
          >
            /
          </kbd>
        ) : null
      ) : (
        <button
          type="button"
          onClick={() => {
            onChange("");
            // The button goes away with the text; focus stays in the field.
            ref.current?.focus();
          }}
          aria-label={t("dataList.clearSearch")}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute top-1/2 right-0 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full outline-none focus-visible:ring-[3px] sm:size-(--control-h)"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export interface FilterBarSelectOption {
  value: string;
  label: string;
  /** A second, muted line in the menu (never on the pill). */
  detail?: string;
}

/** Stands in the Select for the menu's action item; never a filter value. */
const SELECT_ACTION_VALUE = "__filter-bar-action__";

/**
 * One enum dimension as a pill-shaped Radix Select. `allValue` is the
 * "no filter" sentinel (the surfaces use `"ALL"`); the pill counts as
 * active for any other value and then renders `label: valueLabel` plus
 * the clear ✕.
 */
export function FilterBarSelect({
  label,
  value,
  onValueChange,
  options,
  allValue = "ALL",
  allLabel,
  action,
  slot,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: FilterBarSelectOption[];
  allValue?: string;
  allLabel: string;
  /**
   * The dimension's own "manage" action ("Kategorien verwalten…"), as the
   * menu's last item behind a divider. Choosing it runs `onSelect` and
   * leaves the filter as it was.
   */
  action?: { label: string; onSelect: () => void; slot?: string };
  /** Names the dimension on its wrapper, for tests and links. */
  slot?: string;
}) {
  const active = value !== allValue;
  const activeLabel = active
    ? (options.find((o) => o.value === value)?.label ?? value)
    : null;
  return (
    <span data-slot={slot} className="relative inline-flex shrink-0">
      <Select
        value={value}
        onValueChange={(next) => {
          if (next === SELECT_ACTION_VALUE) action?.onSelect();
          else onValueChange(next);
        }}
      >
        <SelectTrigger
          // A combobox takes no name from its content, so it is named here,
          // with exactly the text it shows (WCAG 2.5.3).
          aria-label={active ? `${label}: ${activeLabel}` : label}
          data-slot="filter-bar-pill"
          data-active={active ? "true" : "false"}
          // Names the menu's action item while the menu is closed (and in a
          // server render, which never has the menu).
          data-action={action ? (action.slot ?? "action") : undefined}
          className={cn(
            PILL_CLASSES,
            active && cn(PILL_ACTIVE_CLASSES, "pr-8"),
          )}
        >
          {active ? (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              {activeLabel}
            </span>
          ) : (
            <span className="text-muted-foreground">{label}</span>
          )}
        </SelectTrigger>
        {/* `position="popper"` is load-bearing: this trigger paints its
            own label spans and mounts no `SelectValue`, and Radix's
            default item-aligned placement silently skips ALL positioning
            when the value node is absent — the open menu then lays out
            below the height-locked app shell, fully off-viewport. Popper
            placement has no value-node dependency and anchors the menu
            under the pill like the date-range popover next to it. */}
        <SelectContent position="popper" align="start">
          <SelectItem value={allValue}>{allLabel}</SelectItem>
          {options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {opt.detail ? (
                <span className="flex min-w-0 flex-col">
                  <span className="max-w-64 truncate">{opt.label}</span>
                  <span className="text-muted-foreground max-w-64 truncate text-xs">
                    {opt.detail}
                  </span>
                </span>
              ) : (
                opt.label
              )}
            </SelectItem>
          ))}
          {action ? (
            <>
              <SelectSeparator />
              <SelectItem
                value={SELECT_ACTION_VALUE}
                data-slot={action.slot ?? "filter-bar-select-action"}
                className="text-muted-foreground"
              >
                {action.label}
              </SelectItem>
            </>
          ) : null}
        </SelectContent>
      </Select>
      {active && (
        <ClearPillButton
          label={label}
          onClear={() => onValueChange(allValue)}
        />
      )}
    </span>
  );
}

/**
 * One dimension that takes several values at once (OR inside it), as a pill
 * over a menu of checkboxes that stays open while values are toggled. Active
 * once any value is set; the pill then shows `label: valueLabel` and the
 * clear ✕ empties the dimension.
 */
export function FilterBarMultiSelect({
  label,
  values,
  onToggle,
  onClear,
  options,
  valueLabel,
  slot,
}: {
  label: string;
  values: ReadonlySet<string>;
  onToggle: (value: string) => void;
  onClear: () => void;
  options: ReadonlyArray<FilterBarSelectOption & { icon?: React.ReactNode }>;
  /** What the pill shows while active ("Befund", "2 Typen"). */
  valueLabel: string;
  slot?: string;
}) {
  const active = values.size > 0;
  return (
    <span data-slot={slot} className="relative inline-flex shrink-0">
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={active ? `${label}: ${valueLabel}` : label}
          data-slot="filter-bar-pill"
          data-active={active ? "true" : "false"}
          className={cn(
            PILL_CLASSES,
            "outline-none",
            "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            active && cn(PILL_ACTIVE_CLASSES, "pr-8"),
          )}
        >
          {active ? (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              {valueLabel}
            </span>
          ) : (
            <span className="text-muted-foreground">{label}</span>
          )}
          {/* The same chevron the select pills carry. */}
          <ChevronDown
            className="text-muted-foreground -me-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label={label}>
          {options.map((opt) => (
            <DropdownMenuCheckboxItem
              key={opt.value}
              checked={values.has(opt.value)}
              onCheckedChange={() => onToggle(opt.value)}
              onSelect={(event) => event.preventDefault()}
            >
              {opt.icon}
              {opt.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {active && <ClearPillButton label={label} onClear={onClear} />}
    </span>
  );
}

/**
 * The date-range dimension as a pill-shaped Popover with the existing
 * from/to `DateInput` pair inside. Active as soon as either bound is
 * set; the pill then shows the formatted range and the clear ✕ resets
 * both bounds.
 */
export function FilterBarDateRange({
  label,
  from,
  to,
  onFromChange,
  onToChange,
  idPrefix,
}: {
  label: string;
  /** ISO day string (`YYYY-MM-DD`) or empty string. */
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  /** Unique prefix for the two input ids (label association). */
  idPrefix: string;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const active = from !== "" || to !== "";
  const display = active
    ? `${from ? fmt.dateShortSmart(from) : "…"}–${to ? fmt.dateShortSmart(to) : "…"}`
    : null;
  const clear = () => {
    onFromChange("");
    onToChange("");
  };
  return (
    <span className="relative inline-flex shrink-0">
      <Popover>
        <PopoverTrigger
          data-slot="filter-bar-pill"
          data-active={active ? "true" : "false"}
          className={cn(
            PILL_CLASSES,
            "outline-none",
            "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            active && cn(PILL_ACTIVE_CLASSES, "pr-8"),
          )}
        >
          {active ? (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              {display}
            </span>
          ) : (
            <span className="text-muted-foreground">{label}</span>
          )}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto space-y-3 p-4">
          <div className="flex flex-col gap-1">
            <Label
              htmlFor={`${idPrefix}-from`}
              className="text-muted-foreground text-xs"
            >
              {t("dataList.dateFrom")}
            </Label>
            <DateField
              id={`${idPrefix}-from`}
              className="w-44"
              value={from}
              max={to || undefined}
              onChange={onFromChange}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label
              htmlFor={`${idPrefix}-to`}
              className="text-muted-foreground text-xs"
            >
              {t("dataList.dateTo")}
            </Label>
            <DateField
              id={`${idPrefix}-to`}
              className="w-44"
              value={to}
              min={from || undefined}
              onChange={onToChange}
            />
          </div>
        </PopoverContent>
      </Popover>
      {active && <ClearPillButton label={label} onClear={clear} />}
    </span>
  );
}

/**
 * v1.18.5 — value-range filter pill (backlog G). Mirrors
 * `FilterBarDateRange` but over a numeric `[min, max]` band; either bound
 * may be left empty for an open-ended range. State stays as strings (the
 * raw input value) so the owning component controls coercion; empty string
 * means "unset". The pill shows `min – max` with an ellipsis for an open
 * bound, exactly as the date range does.
 */
export function FilterBarNumberRange({
  label,
  min,
  max,
  onMinChange,
  onMaxChange,
  idPrefix,
  fromLabel,
  toLabel,
}: {
  label: string;
  /** Raw input string (a number) or empty string when unset. */
  min: string;
  max: string;
  onMinChange: (value: string) => void;
  onMaxChange: (value: string) => void;
  /** Unique prefix for the two input ids (label association). */
  idPrefix: string;
  fromLabel: string;
  toLabel: string;
}) {
  const active = min !== "" || max !== "";
  const display = active ? `${min || "…"}–${max || "…"}` : null;
  const clear = () => {
    onMinChange("");
    onMaxChange("");
  };
  return (
    <span className="relative inline-flex shrink-0">
      <Popover>
        <PopoverTrigger
          data-slot="filter-bar-pill"
          data-active={active ? "true" : "false"}
          className={cn(
            PILL_CLASSES,
            "outline-none",
            "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            active && cn(PILL_ACTIVE_CLASSES, "pr-8"),
          )}
        >
          {active ? (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              {display}
            </span>
          ) : (
            <span className="text-muted-foreground">{label}</span>
          )}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto space-y-3 p-4">
          <div className="flex flex-col gap-1">
            <Label
              htmlFor={`${idPrefix}-min`}
              className="text-muted-foreground text-xs"
            >
              {fromLabel}
            </Label>
            <Input
              id={`${idPrefix}-min`}
              type="number"
              inputMode="decimal"
              className="w-44"
              value={min}
              onChange={(e) => onMinChange(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label
              htmlFor={`${idPrefix}-max`}
              className="text-muted-foreground text-xs"
            >
              {toLabel}
            </Label>
            <Input
              id={`${idPrefix}-max`}
              type="number"
              inputMode="decimal"
              className="w-44"
              value={max}
              onChange={(e) => onMaxChange(e.target.value)}
            />
          </div>
        </PopoverContent>
      </Popover>
      {active && <ClearPillButton label={label} onClear={clear} />}
    </span>
  );
}
