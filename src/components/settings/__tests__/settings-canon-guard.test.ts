/**
 * Settings and Admin say one thing one way (docs/contributing/ui-standards.md
 * §12, §13). Three rules that used to drift file by file:
 *
 * - a heading comes from `SettingsCardHeader`, `SectionHeading` or
 *   `ListHeading`; the hand-written `<h2>`/`<h3>` that remain are listed per
 *   file and only get fewer
 * - a past instant in a row or a cell reads "today, 07:12" through
 *   `formatInstant` / `useInstant`; the relative form ("3 hours ago") is gone
 * - "Cancel" is `common.cancel`, never a key of its own with the same word
 *   (the Telegram bot's buttons are not the app's interface)
 */

import { describe, expect, it } from "vitest";

import {
  readSourceFolder,
  requireFloor,
} from "@/__tests__/helpers/source-files";

import en from "../../../../messages/en.json";

const ROOTS = ["src/components/settings", "src/components/admin"];

/** Hand-written headings that remain; the number per file only falls. */
const HEADINGS: Record<string, number> = {
  "src/components/admin/notification-health-card.tsx": 1,
  "src/components/admin/reminders-section.tsx": 1,
  "src/components/admin/user-management-section.tsx": 2,
  "src/components/settings/access/managed-profile-activity.tsx": 1,
  "src/components/settings/access/managed-profile-card.tsx": 1,
  "src/components/settings/access/managed-profile-guardians.tsx": 1,
  "src/components/settings/ai/named-chains-parts.tsx": 1,
  "src/components/settings/dashboard-layout/widget-lists.tsx": 2,
  "src/components/settings/export-section.tsx": 2,
  "src/components/settings/integrations/apple-health-card.tsx": 3,
  "src/components/settings/integrations/credentials-form.tsx": 1,
  "src/components/settings/integrations/fitbit-removal-notice.tsx": 1,
  "src/components/settings/integrations/integration-add-sheet.tsx": 1,
  "src/components/settings/notification-matrix.tsx": 2,
  "src/components/settings/settings-mobile-nav.tsx": 1,
};

const sources = ROOTS.flatMap((root) =>
  readSourceFolder(root, {
    floor: 50,
    include: (rel) => !rel.includes("__tests__"),
  }).map(([path, text]) => [`${root}/${path}`, text] as const),
);

describe("settings and admin canon", () => {
  it("draws headings through the primitives", () => {
    const found: Record<string, number> = {};
    for (const [file, text] of sources) {
      if (file.endsWith("/_card-header.tsx")) continue;
      const n = text.match(/<h[23][\s>]/g)?.length ?? 0;
      if (n > 0) found[file] = n;
    }
    requireFloor("files with a hand-written heading", Object.keys(found), 5);
    expect(found).toEqual(HEADINGS);
  });

  it("writes past instants one way", () => {
    const offenders = sources
      .filter(([, text]) =>
        /formatDateOrRelative|formatRelativeShort|\{fmt\.dateTime\((?:row|entry|c|e)\.(?:createdAt|updatedAt)\)/.test(
          text,
        ),
      )
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it("has one word for Cancel in every locale", () => {
    const walk = (node: unknown, path: string): string[] =>
      typeof node === "string"
        ? node === "Cancel" &&
          path !== "common.cancel" &&
          !path.startsWith("telegram.")
          ? [path]
          : []
        : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
            walk(v, path ? `${path}.${k}` : k),
          );
    expect(walk(en, "")).toEqual([]);
  });
});
