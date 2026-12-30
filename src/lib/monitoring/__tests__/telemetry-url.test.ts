import { describe, expect, it } from "vitest";

import { PATH_SECRET_PATHS } from "@/lib/logging/redact";

import { telemetryUrl } from "../telemetry-url";

describe("telemetryUrl", () => {
  it.each([
    ["https://h.example/labs?q=hiv", "https://h.example/labs"],
    ["/coach?ask=how%20bad", "/coach"],
    [
      "https://h.example/auth/register?invite=x",
      "https://h.example/auth/register",
    ],
    [
      "https://h.example/c/secret/view#k=words",
      "https://h.example/c/[REDACTED]/view",
    ],
    ["inline", "inline"],
  ])("%s", (raw, expected) => {
    expect(telemetryUrl(raw)).toBe(expected);
  });

  it("masks every path credential the log masks", () => {
    expect(PATH_SECRET_PATHS.length).toBeGreaterThan(5);
    for (const { prefix } of PATH_SECRET_PATHS) {
      expect(telemetryUrl(`https://h.example${prefix}s3cret?x=1#y`)).toBe(
        `https://h.example${prefix}[REDACTED]`,
      );
    }
  });
});
