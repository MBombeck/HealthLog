/**
 * The illness day sheet names its day in the reader's date format. Its title
 * and day summary printed the raw `YYYY-MM-DD` key.
 */
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { unitPreference: "metric", glucoseUnit: null },
    isAuthenticated: true,
  }),
  useAccountOnceMounted: () => ({
    unitPreference: "metric",
    glucoseUnit: null,
  }),
}));

vi.mock("@/components/ui/responsive-sheet", () => ({
  ResponsiveSheet: ({
    title,
    children,
  }: {
    title: ReactNode;
    children: ReactNode;
  }) => (
    <div>
      <h2 data-slot="title">{title}</h2>
      {children}
    </div>
  ),
}));

vi.mock("../use-illness", () => ({
  useIllnessDayLog: () => ({ isSuccess: false, data: undefined }),
  useUpsertDayLog: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

import { I18nProvider } from "@/lib/i18n/context";
import type { Locale } from "@/lib/i18n/config";
import { LogDaySheet } from "../log-day-sheet";

function render(locale: Locale): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <LogDaySheet
        open
        onOpenChange={() => {}}
        episodeId="e1"
        date="2023-03-15"
        onsetDate="2023-03-10"
      />
    </I18nProvider>,
  );
}

function title(html: string): string {
  const m = /<h2 data-slot="title">(.*?)<\/h2>/.exec(html);
  return m?.[1] ?? "";
}

describe("<LogDaySheet> day title", () => {
  it("formats the day in English, never as the raw key", () => {
    const html = render("en");
    expect(title(html)).toBe("Log 03/15/2023");
    expect(html).not.toMatch(/>[^<]*2023-03-15[^<]*</);
  });

  it("formats the day in German date order", () => {
    expect(title(render("de"))).toContain("15.03.2023");
  });
});
