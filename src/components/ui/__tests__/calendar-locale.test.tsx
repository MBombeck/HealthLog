/**
 * What a screen reader hears on the calendar's buttons, per language. The
 * plain date-fns locales carry month names only, and react-day-picker then
 * announces "Go to the Next Month" in English to everybody.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { primeLocales } from "@/__tests__/helpers/prime-locales";
import { DateFieldCalendar } from "@/components/ui/date-field-calendar";
import { locales } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

primeLocales(...locales);

const ENGLISH = [
  "Go to the Next Month",
  "Go to the Previous Month",
  "Navigation bar",
];

describe("calendar button labels", () => {
  it.each(locales)("%s", (locale) => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider initialLocale={locale}>
          <DateFieldCalendar
            appLocale={locale}
            selected={undefined}
            today={undefined}
            onSelect={() => {}}
            disabled={undefined}
            defaultMonth={new Date(2026, 5, 1)}
          />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain("aria-label=");
    for (const label of ENGLISH) {
      if (locale === "en") expect(html).toContain(label);
      else expect(html).not.toContain(label);
    }
  });
});
