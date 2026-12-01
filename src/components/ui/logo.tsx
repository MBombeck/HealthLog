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
 * (`scripts/brand/generate-icons.mjs`). The pulse line runs from edge to
 * edge and starts and ends on the outline's centre line; outline and pulse
 * are one stroked path with one width, so the line joins the heart inside a
 * single stroke, with no seam, no cap poking out and no clip path (whose id
 * a second Logo on the page would share).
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
      <path
        d={MARK.heart}
        fill="currentColor"
        fillOpacity={MARK.tint}
        stroke="none"
      />
      <path d={`${MARK.heart} ${MARK.pulse}`} />
    </svg>
  );
}
