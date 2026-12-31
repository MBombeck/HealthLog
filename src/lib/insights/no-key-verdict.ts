import type { Locale } from "@/lib/i18n/config";
import type { MetricSignal } from "@/lib/insights/metric-signal";

export type InsightLocale = Locale;

/**
 * A per-locale table with English required.
 *
 * English is required so the fallback arm can never itself be undefined; every
 * other locale is optional so a genuinely missing body degrades to English
 * rather than to `undefined`. Every table of the no-key texts fills all six.
 */
export type Localized<T> = { en: T } & Partial<Record<InsightLocale, T>>;

export function pick<T>(locale: InsightLocale, table: Localized<T>): T {
  return table[locale] ?? table.en;
}

/**
 * v1.28.40 — the verdict-first opener for the deterministic floor. A tiny
 * CLOSED vocabulary keyed by (direction, outsideNormalSwing) so the line leads
 * with MEANING before the number, matching the warm AI voice above it. It
 * introduces no new figure and no new claim — the numbers still come from the
 * value sentence right after — so grounding is untouched. Returns null when the
 * signal is too thin to state a confident read (no baseline / no delta), in
 * which case the line simply opens on the value as before.
 */
const VERDICT_STEADY: Localized<string> = {
  de: "Stabil und wie gewohnt",
  en: "Steady and much as usual",
  fr: "Stable, comme d’habitude",
  es: "Estable, como de costumbre",
  it: "Stabile, come al solito",
  pl: "Stabilnie, tak jak zwykle",
  nl: "Stabiel en zoals gewoonlijk",
  ru: "Стабильно, как обычно",
  "pt-BR": "Estável e como de costume",
  tr: "Dengeli, her zamanki gibi",
};

const VERDICT_FAVOURABLE: Localized<string> = {
  de: "Das geht in eine gute Richtung",
  en: "This is moving in a good direction",
  fr: "Cela évolue dans le bon sens",
  es: "Esto va en buena dirección",
  it: "Sta andando nella direzione giusta",
  pl: "To zmierza w dobrym kierunku",
  nl: "Dit gaat de goede kant op",
  ru: "Это движется в хорошую сторону",
  "pt-BR": "Isso está indo numa boa direção",
  tr: "İyi bir yönde ilerliyor",
};

const VERDICT_OFF_USUAL: Localized<string> = {
  de: "Zuletzt etwas außerhalb deines üblichen Rahmens",
  en: "A little off your usual lately",
  fr: "Un peu en dehors de tes repères habituels ces derniers temps",
  es: "Últimamente algo fuera de tu rango habitual",
  it: "Ultimamente un po’ fuori dal tuo intervallo abituale",
  pl: "Ostatnio nieco poza twoim zwykłym zakresem",
  nl: "De laatste tijd iets buiten je gebruikelijke bereik",
  ru: "В последнее время немного выходит за ваши обычные рамки",
  "pt-BR": "Ultimamente um pouco fora do seu padrão habitual",
  tr: "Son zamanlarda her zamanki aralığınızın biraz dışında",
};

export function verdictLead(
  signal: MetricSignal,
  locale: InsightLocale,
): string | null {
  // Inside the user's own usual swing → a steady, reassuring verdict.
  if (signal.outsideNormalSwing === false) {
    return pick(locale, VERDICT_STEADY);
  }
  // Outside the usual swing → is the move in a favourable or unfavourable
  // direction? For a target-band metric the direction alone can't say, so it
  // stays a neutral "worth a look" verdict.
  if (
    signal.outsideNormalSwing === true &&
    signal.delta !== null &&
    signal.delta !== 0
  ) {
    const favourable =
      signal.direction === "higher-better"
        ? signal.delta > 0
        : signal.direction === "lower-better"
          ? signal.delta < 0
          : null;
    if (favourable === true) {
      return pick(locale, VERDICT_FAVOURABLE);
    }
    return pick(locale, VERDICT_OFF_USUAL);
  }
  // No baseline / no usable delta → no confident verdict; open on the value.
  return null;
}
