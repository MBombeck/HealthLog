"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * v1.4.27 — shared `<select>` primitive.
 *
 * Three settings/admin surfaces (`AccountSection`, `TimezonePicker`,
 * `GeneralSettingsSection`) each declared a local `NATIVE_SELECT_CLASS`
 * constant that traced the same visual contract as the shadcn
 * `<SelectTrigger>` (border + bg + ring tokens, focus vocabulary).
 * The three copies had drifted slightly — one dropped `w-full`,
 * another dropped the `shadow-xs` token — so the three forms rendered
 * at subtly different weights despite reading "the same select" to
 * the user.
 *
 * The primitive collapses the duplicates. Consumers wrap it like a
 * raw `<select>` and the className still composes via `cn(...)` so
 * site-specific tweaks (`sm:max-w-sm`, etc.) keep working.
 *
 * Height: 44 px under a finger, `--control-h` from `sm` up (40 px, 36 px
 * on a desktop), the same as `<Input>` and `<SelectTrigger>`, so every
 * form field on the same row reads at the same height (UI standards §12).
 *
 * Why native? The shadcn `<Select>` from `@radix-ui/react-select` is
 * the better keyboard experience on desktop but pulls in extra
 * client JS and does not show the iOS / Android native picker.
 * Settings/admin surfaces benefit from the native picker (especially
 * for the 400-entry timezone list) so we deliberately stay on
 * `<select>` here. The styled primitive keeps the visual rhythm
 * uniform with the rest of the form's `<Input>` + `<SelectTrigger>`
 * rows.
 */
// v1.4.34 — floor at 44 px on mobile to clear WCAG 2.5.5; shrink
// to 40 px on sm+ where the pointer precision is higher.
//
// Chevron symmetry: `appearance-none` drops the browser-drawn dropdown arrow,
// whose right inset is OS-controlled and reads visibly farther from the edge
// than the value text sits from the left. We paint our own chevron as a
// background SVG positioned `right 0.75rem center` (12 px) so its inset mirrors
// the left text padding (`px-3`) — matching the shadcn `<SelectTrigger>`.
// Doing it as a background (rather than an overlay element) keeps `<select>` a
// single element, so every call site's width / margin className still composes
// straight onto it. `pe-9` reserves room so a long value never runs under the
// chevron. The chevron glyph is the same path Lucide's `ChevronDownIcon` draws.
// Disabled: dimmed and not-allowed, the same as `<Input>` and the shadcn
// `<SelectTrigger>`, so a locked field never reads as one that takes a choice.
// Colour: `currentColor` inside a background-image data URI resolves to black
// (no CSS cascade reaches it), which read as a near-black arrow on the light
// theme. The stroke is therefore baked per theme into the
// `--native-select-chevron` custom property in `globals.css`, pinned to the
// theme's `--muted-foreground` — same colour the shadcn `<SelectTrigger>`
// chevron uses.

// Fill: the one field fill of every field (`bg-transparent dark:bg-input/30`,
// `field-fill.test.ts`). In the page colour a select on a card read as a hole
// beside the inputs of the same form. The option
// list names its own surface, because some engines paint it in the select's
// (here translucent) colour.
//
// Long values: the height is a floor and the chosen option wraps, so a value
// too long for a phone is read whole instead of cut short.
//
// Type size: 16 px on a touch screen, 14 px only under a mouse or trackpad
// (`pointer-fine`, globals.css). iOS Safari zooms the page into a focused
// `<select>` whose text is smaller than 16 px, the same as into an input.
export const NATIVE_SELECT_CLASS =
  "border-input bg-transparent dark:bg-input/30 [&_option]:bg-popover [&_option]:text-popover-foreground [&_optgroup]:bg-popover [&_optgroup]:text-popover-foreground text-foreground placeholder:text-muted-foreground focus-visible:border-input-focus flex min-h-11 sm:min-h-(--control-h) w-full appearance-none whitespace-normal rounded-md border ps-3 pe-9 py-1 text-base pointer-fine:text-sm shadow-xs transition-[color,box-shadow] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 bg-[image:var(--native-select-chevron)] bg-[length:1rem] bg-[position:right_0.75rem_center] bg-no-repeat";

export type NativeSelectProps = React.SelectHTMLAttributes<HTMLSelectElement>;

export function NativeSelect({
  className,
  children,
  style,
  ...props
}: NativeSelectProps) {
  return (
    <select
      data-slot="native-select"
      className={cn(NATIVE_SELECT_CLASS, className)}
      style={style}
      {...props}
    >
      {children}
    </select>
  );
}
