/**
 * The tile strip's grid, decided by CSS alone from the tile count.
 *
 * A tile is at least 10.5 rem wide with a 0.75 rem gap, so n columns fit
 * once the strip is (11.25 n - 0.75) rem wide. Rows split evenly: six or
 * more tiles take six columns where six fit, three where they do not, two on
 * a phone (2+2+2); four and five take one row where it fits, two columns
 * otherwise; three take a row or two columns. At 1440 px six fit, also beside
 * the docked day. The grid sits inside a size container (`@container`); the
 * class strings are literal so Tailwind sees them.
 *
 * The gap stays 0.75 rem, not the 1 rem between two cards: at 1 rem a row of
 * five tiles at 1440 px is 3 px narrower per tile, and the blood pressure
 * tile no longer fits its unit beside the value. The score row above shares
 * these columns and this gap.
 *
 * Where five or six stand in one row and a tile stays under 11.625 rem, its
 * side inset is the phone's 1 rem: with 1.5 rem the heading "HRV (RMSSD)"
 * ends in an ellipsis and hides which of the two statistics it is.
 */
const BASE = "grid auto-rows-fr gap-3 grid-cols-2";

const BY_COUNT: Record<number, string> = {
  3: `${BASE} @min-[33rem]:grid-cols-3`,
  4: `${BASE} @min-[44.25rem]:grid-cols-4`,
  5: `${BASE} @min-[55.5rem]:grid-cols-5 @min-[55.5rem]:@max-[61.25rem]:**:data-[slot=trend-card]:px-4 @min-[55.5rem]:@max-[61.25rem]:**:data-[slot=trend-card-skeleton]:px-4`,
};

const SIX_UP = `${BASE} @min-[33rem]:grid-cols-3 @min-[66.75rem]:grid-cols-6 @min-[66.75rem]:@max-[73.5rem]:**:data-[slot=trend-card]:px-4 @min-[66.75rem]:@max-[73.5rem]:**:data-[slot=trend-card-skeleton]:px-4`;

/** The grid classes for a strip of `count` tiles. */
export function tileGridClass(count: number): string {
  if (count >= 6) return SIX_UP;
  return BY_COUNT[count] ?? BASE;
}
