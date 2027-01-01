/**
 * A wrench that leads into Settings carries the page it stands on, and the
 * settings page leads back there by that page's name.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";
import { withSettingsOrigin } from "@/lib/navigation/settings-origin";

import { SettingsHubBackLink } from "../settings-hub-back-link";

function back(origin?: string | string[]) {
  const html = renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <SettingsHubBackLink
        href="/settings/modules"
        labelKey="settings.sections.modules.title"
        origin={origin}
      />
    </I18nProvider>,
  );
  return {
    href: /href="([^"]+)"/.exec(html)?.[1],
    text: html.replace(/<[^>]+>/g, ""),
  };
}

describe("withSettingsOrigin", () => {
  it("adds the page, before a hash", () => {
    expect(withSettingsOrigin("/settings/layout/insights", "/insights")).toBe(
      "/settings/layout/insights?from=%2Finsights",
    );
    expect(withSettingsOrigin("/settings/modules/cycle#a", "/cycle")).toBe(
      "/settings/modules/cycle?from=%2Fcycle#a",
    );
  });

  it("adds nothing from inside Settings or without a page", () => {
    expect(withSettingsOrigin("/settings/x", "/settings/modules")).toBe(
      "/settings/x",
    );
    expect(withSettingsOrigin("/settings/x", null)).toBe("/settings/x");
  });
});

describe("<SettingsHubBackLink>", () => {
  it.each([
    ["/medications", "Medications"],
    ["/insights", "Insights"],
    ["/insights/sleep", "Sleep"],
  ])("leads back to %s by its name", (origin, name) => {
    expect(back(origin)).toMatchObject({
      href: origin,
      text: expect.stringContaining(name),
    });
  });

  it.each([
    undefined,
    "/nowhere",
    "//elsewhere.example",
    "https://elsewhere.example/medications",
    ["/medications", "/insights"],
  ])("leads to the settings list for %s", (origin) => {
    expect(back(origin).href).toBe("/settings/modules");
  });
});
