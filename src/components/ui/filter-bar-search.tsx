"use client";

import * as React from "react";
import { Search, X } from "lucide-react";

import { Input } from "@/components/ui/input";
import { useTranslations } from "@/lib/i18n/context";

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
