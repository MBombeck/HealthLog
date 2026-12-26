/**
 * The colour of an effort zone, the same in the zone bar and behind the
 * heart-rate curve. Five series tokens cover the five-zone models; Apple's
 * zones run to nine, and the sixth onwards takes the same hues mixed towards
 * the card, so no two zones of one bar look alike.
 */
const SERIES = 5;

export function zoneColour(zone: number): string {
  const token = `var(--chart-${((zone - 1) % SERIES) + 1})`;
  return zone <= SERIES
    ? token
    : `color-mix(in oklab, ${token} 55%, var(--card))`;
}
