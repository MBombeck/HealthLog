/**
 * A menu path in the docs exists in the app. "Settings > X" and "Admin > X"
 * start with the title a section carries in the menu, so a section that is
 * renamed takes its instructions along. The two install templates are held to
 * what is encrypted at rest, beside it.
 */
import { describe, expect, it } from "vitest";

import en from "../../messages/en.json";
import { ADMIN_SECTIONS } from "@/components/admin/admin-shell";
import { SETTINGS_SECTIONS } from "@/components/settings/settings-shell";

import { readSource, readSourceFolder } from "./helpers/source-files";

/** Paths in another program's own settings, by file. */
const ELSEWHERE: Record<string, readonly string[]> = {
  "integrations/gadgetbridge.md": ["Data management"],
  "integrations/garmin.md": ["Personal API"],
  "integrations/home-assistant.md": ["Automations"],
  "self-hosting/document-folders.md": ["Service Accounts"],
  "self-hosting/portainer/README.md": ["App Templates"],
  "self-hosting/unraid.md": ["Docker"],
  // The medication's own settings.
  "using/medication-supply.md": ["Supply"],
};

const title = (key: string): string =>
  key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)[part],
      en,
    ) as string;

const TITLES = {
  Settings: SETTINGS_SECTIONS.map((s) => title(s.titleKey)),
  // `/admin/setup` is a page of its own, opened from the account settings.
  Admin: [...ADMIN_SECTIONS.map((s) => title(s.titleKey)), "Setup"],
};

// The name ends where the sentence goes on in small letters.
const MENU_PATH = /\b(Settings|Admin) > ([A-Z][\w']*(?: (?:& )?[\w']+)*)/g;
const SENTENCE = / (?:while|inside|within|on|the|decides|shows|and|is|or)\b.*$/;

const paths = readSourceFolder("docs", {
  floor: 60,
  extensions: [".md"],
  include: (rel) => !/^(adr|contributing|migration|releases)\//.test(rel),
}).flatMap(([rel, text]) =>
  // A path wrapped over two lines, and one set in bold or in italics.
  [
    ...text
      .replace(/\s*\n\s*/g, " ")
      .replace(/\*+/g, "")
      .matchAll(MENU_PATH),
  ].map((match) => ({
    rel,
    root: match[1] as keyof typeof TITLES,
    rest: match[2].replace(SENTENCE, ""),
  })),
);

describe("menu paths in the docs", () => {
  it("finds the paths it is about", () => {
    expect(paths.length).toBeGreaterThan(60);
  });

  it("promises no encrypted timeline where readings are plaintext", () => {
    for (const [file, anchor] of [
      ["docs/self-hosting/portainer/templates.json", "personal health tracker"],
      ["docs/self-hosting/unraid/healthlog.xml", "personal health tracker"],
      ["README.md", "AES-256-GCM"],
    ] as const) {
      expect(readSource(file, anchor)).not.toMatch(/encrypted\s+timeline/);
    }
  });

  it("start with a section the app has", () => {
    expect(
      paths
        .filter(
          ({ rel, root, rest }) =>
            !TITLES[root].some(
              // The title, a step below it, or its first word ("Export").
              (name) =>
                `${rest} `.startsWith(`${name} `) ||
                name.startsWith(`${rest} `),
            ) && !ELSEWHERE[rel]?.some((own) => rest.startsWith(own)),
        )
        .map(({ rel, root, rest }) => `${rel}: ${root} > ${rest}`),
    ).toEqual([]);
  });
});
