/**
 * A refused JSON import says why when the server names a reason of its own,
 * and reads as a file that does not match otherwise. A file over the row
 * limit is not a broken file, so it must not read like one.
 */
import { describe, expect, it } from "vitest";

import en from "../../../../../messages/en.json";
import { jsonImportRefusal } from "../json-import-card";

function t(key: string): string {
  let node: unknown = en;
  for (const part of key.split(".")) {
    node = (node as Record<string, unknown> | undefined)?.[part];
  }
  return typeof node === "string" ? node : key;
}

function refusal(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 422,
    headers: { "content-type": "application/json" },
  });
}

describe("jsonImportRefusal", () => {
  it("names a file over the row limit", async () => {
    const text = await jsonImportRefusal(
      refusal({
        data: null,
        error: "Too many measurements in one file",
        meta: { errorCode: "import.rows.too_many" },
      }),
      t,
    );
    expect(text).toBe(t("apiErrors.import.rows.too_many"));
    expect(text).not.toBe("apiErrors.import.rows.too_many");
  });

  it("names a file past the import ceiling of own tags", async () => {
    const text = await jsonImportRefusal(
      refusal({
        data: null,
        error: "Too many custom mood tags for this account",
        meta: { errorCode: "import.mood_tags.too_many" },
      }),
      t,
    );
    expect(text).toBe(t("apiErrors.import.mood_tags.too_many"));
    expect(text).not.toBe("apiErrors.import.mood_tags.too_many");
  });

  it("reads a schema refusal as a file that does not match", async () => {
    const text = await jsonImportRefusal(
      refusal({
        data: null,
        error: "Expected number",
        meta: { errorCode: "http.invalid" },
      }),
      t,
    );
    expect(text).toBe(t("settings.sections.export.import.json.invalidPayload"));
  });
});
