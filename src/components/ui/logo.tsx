import { cn } from "@/lib/utils";

import MARK from "./logo-mark.json";

interface LogoProps {
  className?: string;
  size?: number;
}

/**
 * The brand mark: a heart with a pulse line inside it, drawn in
 * `currentColor` (the ink, `text-primary`, unless the caller sets another
 * colour), so it switches with light and dark.
 *
 * The geometry lives in `logo-mark.json`, the one source the favicon, the
 * README marks and every home-screen icon are generated from
 * (`scripts/brand/generate-icons.mjs`). Heart and pulse share one stroke
 * width, and the pulse ends a stroke width short of the outline instead of
 * being clipped against it, so there is no clip path, no id that a second
 * Logo on the page could collide with, and nothing crosses the outline.
 */
export function Logo({ className, size = 24 }: LogoProps) {
  return (
    <svg
      viewBox={MARK.viewBox}
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={MARK.stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("text-primary shrink-0", className)}
      aria-hidden="true"
    >
      <path d={MARK.heart} fill="currentColor" fillOpacity={MARK.tint} />
      <polyline points={MARK.pulse} />
    </svg>
  );
}
