"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Base textarea primitive — mirror of `<Input>` for multi-line input.
 *
 * v1.4.47 — extracted the iOS-zoom defence + tap-target floor +
 * autocomplete defaults that the bugreport / medications-import /
 * side-effects / admin-feedback textareas were copy-pasting into a
 * single primitive. Six call sites previously each maintained their
 * own className string; any drift between them was a paper-cut waiting
 * to happen.
 *
 * What it bakes in:
 *
 *   - `text-base sm:pointer-fine:text-sm` — iOS Safari zooms the
 *     viewport on focus when the font-size renders below 16 px, which
 *     yanks the keyboard up and leaves the user lost. 16 px on a touch
 *     screen holds the viewport at any width (a phone held sideways is
 *     past `sm`, an iPad past `md`); 14 px only where a mouse or
 *     trackpad drives (`pointer-fine`, globals.css) keeps the compact
 *     desktop look.
 *
 *   - `min-h-11 sm:min-h-9` — WCAG 2.5.5 / Apple HIG floor of 44 px
 *     on touch screens, shrinking to 36 px once we know we have a
 *     pointer (covers `rows={1}` single-line uses without dropping
 *     under the tap-target floor).
 *
 *   - `autoCapitalize="sentences"` — free-text fields read as prose
 *     on iOS / Android by default. Caller can override with `"none"`
 *     for code / JSON / IDs.
 *
 *   - `spellCheck` defaults to `true` — same reasoning.
 *
 *   - `autoComplete` defaults to `"off"` for the same reason as
 *     `<Input>`: HealthLog is a health-data app, and we don't want
 *     a password manager pasting the user's saved password into a
 *     free-text textarea that we then persist server-side. Caller
 *     can opt back in (e.g. `"on"`) per field. When autofill is
 *     skipped, the LastPass / 1Password / Bitwarden ignore hints are
 *     emitted so none of the three offer to fill or save the field.
 *
 *   - Growth. A textarea holds what a person wrote: a list of questions
 *     before a visit, how a day went, a side effect in their own words.
 *     It starts at its `rows` and grows with the text, without a ceiling
 *     of its own, so the whole note stays in view while it is written and
 *     the page or sheet scrolls instead of a box inside it. A cap is what
 *     made a long visit note scroll inside a thirteen-line box (#2043).
 *     `grow={false}` keeps the fixed `rows` box; a caller that sets it says
 *     why in a comment beside it (bulk paste, a chat composer whose thread
 *     scrolls above it). The guard is `textarea-growth-guard.test.ts`.
 *
 *     The measurement: reset the height to `auto` so a shortened note
 *     shrinks again, then set the content height plus the border
 *     (`box-sizing: border-box`). A field measured while it is not laid
 *     out reads 0 and keeps its `rows` height; a width change (the sheet
 *     opening, a phone turning) measures again, so text that rewraps is
 *     never cut off.
 *
 * Composition is via `cn(…)` so callers can override anything — the
 * primitive defaults are the strict pass, not the only pass.
 */
function fitToContent(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  if (el.scrollHeight === 0) {
    el.style.height = "";
    return;
  }
  const border = el.offsetHeight - el.clientHeight;
  el.style.height = `${el.scrollHeight + border}px`;
  // The browser scrolled the caret into view before the field grew, so a
  // line break at the end can leave the new last line below the edge of a
  // scrolling sheet body until the next keystroke. With the caret at the end
  // the field's bottom is the caret: bring it into the nearest scroll box.
  if (
    el === el.ownerDocument.activeElement &&
    el.selectionEnd === el.value.length
  ) {
    revealBottom(el);
  }
}

function revealBottom(el: HTMLElement) {
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight) continue;
    if (!/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const below =
      el.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
    if (below > 0) box.scrollTop += below;
    return;
  }
}

function Textarea({
  className,
  autoComplete,
  autoCapitalize,
  spellCheck,
  grow = true,
  ref,
  onInput,
  ...props
}: React.ComponentProps<"textarea"> & { grow?: boolean }) {
  const innerRef = React.useRef<HTMLTextAreaElement | null>(null);

  const setRef = React.useCallback(
    (el: HTMLTextAreaElement | null) => {
      innerRef.current = el;
      if (typeof ref === "function") return ref(el);
      if (ref) ref.current = el;
    },
    [ref],
  );

  // Controlled fields measure when the value changes; uncontrolled ones
  // through `onInput` below.
  React.useLayoutEffect(() => {
    const el = innerRef.current;
    if (!grow || !el) return;
    fitToContent(el);
  }, [grow, props.value]);

  // Rewrapped text needs a new height when the width changes. Only width:
  // the height this sets must not trigger another measurement.
  React.useEffect(() => {
    const el = innerRef.current;
    if (!grow || !el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitToContent(el);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [grow]);

  const resolvedAutoComplete = autoComplete ?? "off";
  const resolvedAutoCapitalize = autoCapitalize ?? "sentences";
  const resolvedSpellCheck = spellCheck ?? true;
  const skipAutofill = resolvedAutoComplete === "off";

  return (
    <textarea
      ref={setRef}
      data-slot="textarea"
      onInput={(event) => {
        if (grow && props.value === undefined) {
          fitToContent(event.currentTarget);
        }
        onInput?.(event);
      }}
      autoComplete={resolvedAutoComplete}
      autoCapitalize={resolvedAutoCapitalize}
      spellCheck={resolvedSpellCheck}
      data-lpignore={skipAutofill ? "true" : undefined}
      data-1p-ignore={skipAutofill ? "true" : undefined}
      data-bwignore={skipAutofill ? "true" : undefined}
      className={cn(
        // iOS zoom defence + WCAG 2.5.5 tap-target floor; see the
        // primitive's docblock for the full reasoning.
        "border-input text-foreground placeholder:text-muted-foreground dark:bg-input/30 min-h-11 w-full rounded-md border bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9 sm:pointer-fine:text-sm",
        "focus-visible:border-input-focus aria-invalid:focus-visible:ring-[3px]",
        "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
        grow && "resize-none",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
