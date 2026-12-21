/**
 * #2159 — the connection test names an answer without text in the reader's
 * language. The server reports it as `bad_request` without a status (there is
 * no HTTP status for a reply that arrived empty); the English `reason` beside
 * it used to be shown word for word in every language.
 *
 * Mutation check: return `reason` for a `bad_request` without a status and
 * the first case goes red.
 */
import { describe, expect, it } from "vitest";

import de from "../../../../../messages/de.json";
import { localiseTestFailure } from "../shared";

function t(key: string, params?: Record<string, string | number>): string {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      de,
    );
  if (typeof value !== "string") throw new Error(`missing ${key}`);
  return value.replace(/\{(\w+)\}/g, (_, name) => String(params?.[name]));
}

const SERVER_REASON =
  "The provider answered, but without any text. Check the model name.";

describe("localiseTestFailure", () => {
  it("names an answer without text in the reader's language", () => {
    const text = localiseTestFailure(t, {
      reasonCode: "bad_request",
      reason: SERVER_REASON,
      httpStatus: null,
    });
    expect(text).toBe(de.settings.ai.testReasonEmpty);
    expect(text).not.toBe(SERVER_REASON);
  });

  it("keeps the status for a request the endpoint refused", () => {
    expect(
      localiseTestFailure(t, {
        reasonCode: "bad_request",
        reason: "x",
        httpStatus: 400,
      }),
    ).toContain("400");
  });
});
