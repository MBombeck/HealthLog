/**
 * The counter under a text field names its limit only near it, rounded: the
 * paste field read "570 / 16777216 characters".
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { CharCount } from "@/components/ui/char-count";
import { I18nProvider } from "@/lib/i18n/context";
import { primeLocales } from "@/__tests__/helpers/prime-locales";

primeLocales("de");

const render = (used: number, max: number, locale: "en" | "de" = "en") =>
  renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <CharCount used={used} max={max} />
    </I18nProvider>,
  );

describe("<CharCount>", () => {
  it("counts without the limit while the text is far from it", () => {
    const html = render(570, 16_777_216);
    expect(html).toContain("570 characters");
    expect(html).not.toContain("16777216");
    expect(html).not.toContain("16.8M");
  });

  it("names the limit, rounded, from 80 percent on", () => {
    expect(render(13_500_000, 16_777_216)).toContain(
      "13,500,000 characters of 16.8M",
    );
    expect(render(1_700, 2_000, "de")).toContain("1.700 Zeichen von 2000");
  });
});
