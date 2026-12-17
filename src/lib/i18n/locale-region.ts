/**
 * The region of a BCP 47 tag, as the platform parses it: "en-BE" -> "BE",
 * "zh-Hant-TW" -> "TW", "en" -> undefined. Only the region position counts; a
 * two-letter subtag inside an extension ("en-u-kr-latn") or the private-use
 * part ("en-x-de") is no region. A tag that does not parse has none.
 *
 * The one region reader. A hand-rolled split that took the first two-letter
 * subtag after the language read "en-x-de" as Germany, which picked the wrong
 * country's crisis line; `locale-region-guard.test.ts` keeps region reads here.
 */
export function localeRegion(tag: string): string | undefined {
  try {
    return new Intl.Locale(tag).region;
  } catch {
    return undefined;
  }
}
