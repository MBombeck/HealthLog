import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import { CUSTOM_TAG_KEY_PREFIX } from "@/lib/mood/custom-tags";
import { catalogTagLabelKey, isCustomTagKey } from "@/lib/mood/tag-label-key";

import en from "../../../../messages/en.json";

it("derives the label of every tag a migration seeded, retired ones too", () => {
  const root = join(process.cwd(), "prisma/migrations");
  const seeded = new Map<string, string>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sql = readFileSync(join(root, entry.name, "migration.sql"), "utf8");
    for (const [, key, labelKey] of sql.matchAll(
      /'([a-z0-9_]+)'\s*,\s*'(mood\.tag\.[A-Za-z0-9]+)'/g,
    )) {
      seeded.set(key!, labelKey!);
    }
  }
  expect(seeded.size).toBeGreaterThan(40);
  const names: Record<string, string> = en.mood.tag;
  for (const [key, labelKey] of seeded) {
    expect(catalogTagLabelKey(key)).toBe(labelKey);
    expect(names[labelKey.slice("mood.tag.".length)]).toBeTruthy();
  }
});

it("knows a person's own tag by the prefix the server mints", () => {
  expect(isCustomTagKey(`${CUSTOM_TAG_KEY_PREFIX}x`)).toBe(true);
  expect(isCustomTagKey("worked_out")).toBe(false);
});
