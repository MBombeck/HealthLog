/**
 * An evenly stepped value axis: a domain that starts and ends on a tick,
 * and ticks one "nice" step apart (1, 2, 2.5 or 5 times a power of ten).
 *
 * Handing recharts a domain of `["auto", "auto"]` and letting it place the
 * ticks can leave uneven labels once it thins the ones that would collide
 * (75, 90, 105, 135 for a blood pressure line). Explicit ticks on an explicit
 * domain keep every step the same.
 *
 * Pure: no recharts, no React.
 */

export interface NiceAxis {
  domain: [number, number];
  ticks: number[];
}

/**
 * The nice step for a raw step: 1, 2, 2.5, 5 or 10 times a power of ten.
 * `integer` keeps it a whole number: at least 1, and 2.5 only from 25 up.
 */
function niceStep(raw: number, integer = false): number {
  if (integer && raw <= 1) return 1;
  const exponent = Math.floor(Math.log10(raw));
  const magnitude = 10 ** exponent;
  const fraction = raw / magnitude;
  const nice =
    fraction <= 1
      ? 1
      : fraction <= 2
        ? 2
        : fraction <= 2.5 && !(integer && exponent < 1)
          ? 2.5
          : fraction <= 5
            ? 5
            : 10;
  return nice * magnitude;
}

/** Decimal places a step needs, so `0.1 * 3` prints as 0.3. */
function decimalsOf(step: number): number {
  if (Number.isInteger(step)) return 0;
  const text = step.toString();
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * The axis for `values`, with at most `maxTicks` ticks. `zero` pins the
 * lower end at 0 for non-negative data (bars start at the baseline). Null
 * when there is no finite value to scale.
 */
export function niceAxis(
  values: ReadonlyArray<number | null | undefined>,
  options: {
    maxTicks?: number;
    zero?: boolean;
    /** Whole-number ticks only. */
    integer?: boolean;
    /** A ceiling the scale never passes (100 for a percentage of a whole). */
    max?: number;
  } = {},
): NiceAxis | null {
  const finite = values.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  if (finite.length === 0) return null;
  const maxTicks = Math.max(2, options.maxTicks ?? 5);
  let min = Math.min(...finite);
  let max = Math.max(...finite);
  if (options.zero && min >= 0) min = 0;
  if (min === max) {
    // One level: give it room on both sides (or above the baseline).
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    max += pad;
    if (!(options.zero && min === 0)) min -= pad;
  }

  const integer = options.integer ?? false;
  const cap = options.max;
  // The top tick stays at or under the ceiling: rounded down onto a tick.
  const top = (step: number) => {
    const up = Math.ceil(max / step) * step;
    return cap !== undefined && up > cap ? Math.floor(cap / step) * step : up;
  };
  let step = niceStep((max - min) / (maxTicks - 1), integer);
  let lo = Math.floor(min / step) * step;
  let hi = top(step);
  // Rounding both ends out can cost a tick; widen the step until it fits.
  while (Math.round((hi - lo) / step) + 1 > maxTicks) {
    step = niceStep(step * 1.01, integer);
    lo = Math.floor(min / step) * step;
    hi = top(step);
  }

  const decimals = decimalsOf(step);
  const count = Math.round((hi - lo) / step) + 1;
  const ticks = Array.from({ length: count }, (_, i) =>
    Number((lo + i * step).toFixed(decimals)),
  );
  return { domain: [ticks[0], ticks[ticks.length - 1]], ticks };
}

/** Whole-hour steps a duration axis may take, in hours. */
const HOUR_STEPS = [1, 2, 3, 4, 6, 12] as const;

/**
 * A duration axis over minute values whose ticks fall on whole hours, so a
 * label printed in hours names the line it sits on. Letting recharts pick
 * minute ticks (0, 150, 300, 450) and rounding each to hours put "3 h" on
 * the 2.5-hour line. At most `maxTicks` ticks; the domain ends on the last.
 */
export function hourAxis(
  maxMinutes: number,
  options: { maxTicks?: number } = {},
): NiceAxis {
  const maxTicks = Math.max(2, options.maxTicks ?? 6);
  const hours = Number.isFinite(maxMinutes) ? Math.max(0, maxMinutes) / 60 : 0;
  const step =
    HOUR_STEPS.find((s) => Math.ceil(hours / s) + 1 <= maxTicks) ??
    HOUR_STEPS[HOUR_STEPS.length - 1];
  const count = Math.max(1, Math.ceil(hours / step)) + 1;
  const ticks = Array.from({ length: count }, (_, i) => i * step * 60);
  return { domain: [0, ticks[ticks.length - 1]], ticks };
}
