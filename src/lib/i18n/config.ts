export const locales = [
  "de",
  "en",
  "fr",
  "es",
  "it",
  "pl",
  "ko",
  "nl",
  "pt-BR",
  "ru",
  "zh-CN",
  "tr",
] as const;
export type Locale = (typeof locales)[number];

export const defaultLocale: Locale = "en";

/**
 * Locales that write "." as the decimal point and "," between thousands,
 * read from each locale's own number format, so a new locale is placed
 * without a hand-kept list. The Coach's number check parses by it.
 */
export const DECIMAL_POINT_LOCALES: ReadonlySet<Locale> = new Set(
  locales.filter(
    (l) =>
      new Intl.NumberFormat(l)
        .formatToParts(1.5)
        .find((part) => part.type === "decimal")?.value === ".",
  ),
);

/**
 * Narrow an arbitrary stored / request-supplied string to a shipped locale,
 * falling back to the app default.
 *
 * Background paths (the reminder worker, the Coach completion) historically
 * hand-rolled this as `locale === "en" || locale === "de" ? locale : default`,
 * which silently collapsed es / fr / it / pl to English even though their
 * bundles were complete. Route every such coercion through here so adding a
 * locale to `locales` is the only edit a new language needs.
 */
export function isLocale(value: unknown): value is Locale {
  return (
    typeof value === "string" && (locales as readonly string[]).includes(value)
  );
}

/**
 * Tags that resolve to a shipped bundle without an exact locale match.
 * `zh`, `zh-Hans` and `zh-SG` all read the one Simplified Chinese bundle.
 * Other Chinese subtags (`zh-TW`, `zh-HK`) deliberately do not: the bundle is
 * Simplified Chinese with mainland terminology, so those readers stay on
 * English rather than being handed a script they did not ask for.
 */
const LANGUAGE_TAG_ALIASES: Readonly<Record<string, Locale>> = {
  zh: "zh-CN",
  "zh-hans": "zh-CN",
  "zh-sg": "zh-CN",
};

/** Primary subtags that must never resolve through the generic fallback. */
const NON_GENERIC_PRIMARY: ReadonlySet<string> = new Set(["zh"]);

/**
 * Map a BCP-47 language tag (`navigator.language`, one Accept-Language entry)
 * to a shipped locale: an exact match first, case-insensitive so `pt-br`
 * finds `pt-BR`, then an explicit alias, then the primary subtag, so `de-AT`
 * reads German and `pt-PT` reads the one Portuguese bundle rather than
 * English.
 */
export function localeFromLanguageTag(
  tag: string | null | undefined,
): Locale | null {
  const lower = tag?.trim().toLowerCase();
  if (!lower) return null;
  const exact = locales.find((l) => l.toLowerCase() === lower);
  if (exact) return exact;
  const alias = LANGUAGE_TAG_ALIASES[lower];
  if (alias) return alias;
  const primary = lower.split("-")[0];
  if (NON_GENERIC_PRIMARY.has(primary)) return null;
  return locales.find((l) => l.toLowerCase().split("-")[0] === primary) ?? null;
}

export function coerceLocale(locale: string | null | undefined): Locale {
  return locales.includes(locale as Locale)
    ? (locale as Locale)
    : defaultLocale;
}

/**
 * English name of each shipped language, for model-facing directives ("reply
 * in French"). Distinct from `localeLabels`, which is the endonym shown in the
 * language picker — a prompt directive has to be written in the prompt's own
 * language to be reliably followed.
 */
export const localeLanguageNames: Record<Locale, string> = {
  de: "German",
  en: "English",
  fr: "French",
  es: "Spanish",
  it: "Italian",
  pl: "Polish",
  ko: "Korean",
  nl: "Dutch",
  "pt-BR": "Brazilian Portuguese",
  ru: "Russian",
  "zh-CN": "Simplified Chinese",
  tr: "Turkish",
};

export const localeLabels: Record<Locale, string> = {
  de: "Deutsch",
  en: "English",
  fr: "Français",
  es: "Español",
  it: "Italiano",
  pl: "Polski",
  ko: "한국어",
  nl: "Nederlands",
  "pt-BR": "Português (Brasil)",
  ru: "Русский",
  "zh-CN": "简体中文",
  tr: "Türkçe",
};

/**
 * v1.4.25 — locales actively maintained by the project owner.
 * Locales outside this set are machine-translated translations and surface a
 * <MaintainershipBanner> notice at the top of the auth shell so users
 * know to expect rough edges and where to contribute fixes. Promoting
 * a locale here turns the banner off.
 */
const MAINTAINED_LOCALES: ReadonlySet<Locale> = new Set(["de", "en"]);

export function isMaintainedLocale(locale: Locale): boolean {
  return MAINTAINED_LOCALES.has(locale);
}
