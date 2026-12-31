/**
 * No raw type identifier reaches a person. A name without a label falls back
 * to its words (`metricName`, `typeWords`), so a component never ends a label
 * lookup in the identifier itself, nor prints one from a result list.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(process.cwd(), "src");

const RAW = [
  // `t(LABELS[type] ?? type)`, `label ?? channelKey`
  /_(?:LABEL_KEYS?|LABELS)\[[^\]]*\]\s*\?\?\s*(?:type|key|channelKey|metric)\b/,
  /translate(?:Code)?OrNull\([^;]*?\)\s*\?\?\s*(?:type|key|code)\s*;/,
  // `{entry.key}: {entry.count}`, `title={line.key}`
  /\{(?:entry|line|skip|row)\.(?:key|type|reason)\}\s*(?::|\()/,
  /title=\{(?:entry|line|skip|row)\.(?:key|type)\}/,
];

function rawName(source: string): string | null {
  for (const pattern of RAW) {
    const hit = pattern.exec(source);
    if (hit) return hit[0];
  }
  return null;
}

function* componentFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__" && entry.name !== "api")
        yield* componentFiles(path);
    } else if (/\.tsx?$/.test(entry.name)) yield path;
  }
}

describe("raw type names", () => {
  it("recognises the shapes that leaked", () => {
    for (const leak of [
      "t(MEASUREMENT_TYPE_LABEL_KEYS[key as MeasurementType] ?? key)",
      "return CHANNEL_LABEL_KEY[channelKey] ?? channelKey;",
      "return translateOrNull(t, measurementKey) ?? type;",
      "{entry.key}: {entry.count}",
      "{skip.key} ({skip.reason}): {skip.count}",
      "title={line.key}",
    ])
      expect(rawName(leak), leak).not.toBeNull();
    expect(rawName("title={importLineName(line.key, t)}")).toBeNull();
  });

  it("are shown by no component", () => {
    const files = ["components", "app"].flatMap((dir) => [
      ...componentFiles(join(ROOT, dir)),
    ]);
    expect(files.length).toBeGreaterThan(500);
    const hits = files.flatMap((file) => {
      const hit = rawName(readFileSync(file, "utf8"));
      return hit ? [`${relative(ROOT, file)}: ${hit.slice(0, 90)}`] : [];
    });
    expect(hits).toEqual([]);
  });
});
