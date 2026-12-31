/**
 * A card's title never repeats the name of the page it stands on, or of the
 * app. The page heading is right above the card, so such a title says
 * nothing; the card starts with its first row and keeps the name for screen
 * readers (`SettingsCard as="section" aria-label`).
 *
 * Every `SettingsCardHeader` title that is a literal or a `t("key")` is
 * resolved in English and German and compared with the page names of
 * Settings and Admin. A card whose title happens to be another page's name
 * is listed with its reason.
 */
import { describe, expect, it } from "vitest";

import { ADMIN_SECTION_SLUGS } from "@/components/admin/section-slugs";
import { SETTINGS_SECTION_SLUGS } from "@/lib/settings/section-slugs";

import de from "../../messages/de.json";
import en from "../../messages/en.json";
import { readSourceFolder } from "./helpers/source-files";

const BUNDLES = { en, de };

function text(messages: unknown, key: string): string | undefined {
  let at: unknown = messages;
  for (const part of key.split(".")) {
    at = (at as Record<string, unknown> | undefined)?.[part];
  }
  return typeof at === "string" ? at : undefined;
}

/** `file: title key`, and why the card may carry a page's name. */
const ALLOWED: Record<string, string> = {
  "components/settings/privacy-section.tsx: settings.privacy.delete.title":
    "Says how long a deletion takes; its button opens the page of that name.",
};

interface Title {
  file: string;
  key?: string;
  literal?: string;
}

function cardTitles(): Title[] {
  const files = ["components/settings", "components/admin"].flatMap((dir) =>
    readSourceFolder(`src/${dir}`, {
      floor: 50,
      include: (rel) => rel.endsWith(".tsx") && !rel.includes("__tests__"),
    }).map(([rel, source]) => [`${dir}/${rel}`, source] as const),
  );
  return files.flatMap(([file, source]) => {
    return [
      ...source.matchAll(
        /<SettingsCardHeader\b[^>]*?\btitle=(?:"([^"]+)"|\{\s*t\(\s*"([^"]+)"\s*,?\s*\)\s*\})/g,
      ),
    ].map((match) => ({ file, literal: match[1], key: match[2] }));
  });
}

describe("a card title does not repeat its page or the app", () => {
  it("holds in English and German", () => {
    const titles = cardTitles();
    expect(titles.length).toBeGreaterThan(30);

    const offenders = new Set<string>();
    for (const messages of Object.values(BUNDLES)) {
      const pages = new Set(
        [
          ...SETTINGS_SECTION_SLUGS.map((s) => `settings.sections.${s}.title`),
          ...ADMIN_SECTION_SLUGS.map((s) => `admin.section.${s}.title`),
        ]
          .map((key) => text(messages, key))
          .filter((name) => name !== undefined),
      );
      expect(pages.size).toBeGreaterThan(20);
      pages.add("HealthLog");
      for (const { file, key, literal } of titles) {
        const shown = literal ?? text(messages, key!);
        const id = `${file}: ${key ?? literal}`;
        if (shown && pages.has(shown) && !(id in ALLOWED)) offenders.add(id);
      }
    }
    expect([...offenders]).toEqual([]);
  });
});
