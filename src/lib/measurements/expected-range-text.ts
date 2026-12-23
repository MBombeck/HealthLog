/**
 * The client's sentence for a value an import refused as out of range: the
 * metric, and the band it must sit in with its unit ("Weight: expected 1 to
 * 500 kg"). The server's twin is `outOfRangeMessage`; both read the band from
 * `expectedRange` (`value-ranges.ts`), so a percent figure in a kilogram
 * column reads as that, not as "outside the range".
 */
import type { Formatters } from "@/lib/format-locale";
import { withUnit } from "@/lib/format/unit-join";
import type { ExpectedRange } from "@/lib/measurements/value-ranges";
import { metricName } from "@/lib/measurements/type-label-keys";

export type ExpectedRangeOf = ExpectedRange & { type: string };

export function expectedRangeText(
  expected: ExpectedRangeOf,
  t: (key: string, params?: Record<string, string | number>) => string,
  fmt: Pick<Formatters, "number">,
): string {
  const digits = (n: number) => (Number.isInteger(n) ? 0 : 1);
  return t("recordImport.outOfRange", {
    metric: metricName(expected.type, t).full,
    min: fmt.number(expected.min, digits(expected.min)),
    max: withUnit(
      fmt.number(expected.max, digits(expected.max)),
      expected.unit,
    ),
  });
}
