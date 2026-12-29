/**
 * A notification's title and message are plain text on every channel; only
 * the Telegram sender makes markup, and it escapes what it is given. A tag in
 * a bundle text would therefore show up as a tag. The bot's own answers
 * (`telegram.*`) are the exception: they are sent as Telegram HTML directly.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";

function texts(node: unknown, path = ""): Array<[string, string]> {
  if (typeof node === "string") return [[path, node]];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, v]) =>
    texts(v, path ? `${path}.${key}` : key),
  );
}

const TAG = /<\/?(?:b|strong|i|em|u|s|a|code|pre|br)\b[^>]*>/i;

describe.each(locales)("%s", (locale) => {
  const all = texts(
    JSON.parse(
      readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
    ),
  );

  it("carries markup only in the bot's own answers", () => {
    const tagged = all.filter(([, text]) => TAG.test(text)).map(([key]) => key);
    expect(tagged.length).toBeGreaterThan(0);
    expect(tagged.filter((key) => !key.startsWith("telegram."))).toEqual([]);
  });
});
