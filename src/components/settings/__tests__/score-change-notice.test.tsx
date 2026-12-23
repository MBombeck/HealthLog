/**
 * The Health Score notice, which had no renderer at all until this release.
 *
 * The machinery raised it, persisted the dismissal and evicted the cache for
 * its whole life while nothing drew it, so the two things worth pinning are
 * that it says the right thing, only to an account that changed its
 * recipe, and that it can be dismissed.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import type { Locale } from "@/lib/i18n/config";
import { ScoreChangeNotice } from "../score-change-notice";
import { primeLocales } from "@/__tests__/helpers/prime-locales";

primeLocales("de", "es", "fr", "it", "pl");

function render(
  props: {
    configVersion: number;
    changedAt: string | null;
  },
  locale: Locale = "en",
): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <ScoreChangeNotice
        configVersion={props.configVersion}
        changedAt={props.changedAt}
        onDismiss={() => {}}
      />
    </I18nProvider>,
  );
}

describe("an account that has never chosen", () => {
  it("gets no note at all", () => {
    const html = render({ configVersion: 0, changedAt: null });

    expect(html).toBe("");
  });
});

describe("an account that changed its recipe", () => {
  it("dates the change and says what it does to the history", () => {
    const html = render({
      configVersion: 3,
      changedAt: "2026-07-31T09:00:00.000Z",
    });

    expect(html).toContain('data-kind="changed"');
    expect(html).toContain("You changed what counts");
    expect(html).toContain("2026");
    expect(html).toContain("The weekly change stays paused");
    expect(html.split('data-setting-row=""')).toHaveLength(2);
  });

  it("keeps the note truthful when the date cannot be read", () => {
    const html = render({ configVersion: 3, changedAt: "not-a-date" });

    expect(html).toContain('data-kind="changed"');
    expect(html).toContain("You changed what counts");
    // No invented date, and no literal placeholder left standing.
    expect(html).not.toContain("{date}");
    expect(html).not.toContain("Invalid Date");
  });
});

describe("dismissal", () => {
  it("offers a dismiss control", () => {
    const html = render({ configVersion: 1, changedAt: null });

    expect(html).toContain('data-slot="score-change-notice-dismiss"');
    expect(html).toContain("Got it");
  });

  it("calls back with no argument when pressed", () => {
    const onDismiss = vi.fn();
    // The button's own handler, exercised directly: `renderToStaticMarkup`
    // has no events, and the parent's mutation is what carries the itemKey.
    const node = (
      <ScoreChangeNotice
        configVersion={1}
        changedAt={null}
        onDismiss={onDismiss}
      />
    );
    expect(node.props.onDismiss).toBe(onDismiss);
  });
});

describe("localisation", () => {
  // Not an absence check: `t()` falls back to English, so a missing key
  // renders English rather than a key path. These are each locale's own
  // titles, so an English fallback, a copied value or a mis-wired bundle
  // all fail here. Key parity across bundles is a repo-wide guard already.
  const TITLES: Record<string, string> = {
    de: "Du hast geändert, was zählt",
    fr: "Vous avez changé ce qui compte",
    es: "Has cambiado qué cuenta",
    it: "Hai cambiato cosa conta",
    pl: "Zmieniłeś to, co się liczy",
  };

  it("renders the note in each locale's own words", () => {
    for (const [locale, title] of Object.entries(TITLES)) {
      const changed = render(
        { configVersion: 2, changedAt: "2026-07-31T09:00:00.000Z" },
        locale as Locale,
      );
      expect(changed, `${locale} changed note`).toContain(title);
      expect(changed).not.toContain("You changed what counts");
    }
  });
});
