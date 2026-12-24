import { describe, expect, it } from "vitest";

import { resolveHealthCardIssuer } from "../issuer";

describe("the health card issuer", () => {
  it("is the configured https origin, without a trailing slash", () => {
    expect(
      resolveHealthCardIssuer({ APP_URL: "https://health.example.org/" }),
    ).toEqual({ ok: true, iss: "https://health.example.org" });
    expect(
      resolveHealthCardIssuer({ APP_URL: "https://health.example.org/app" }),
    ).toEqual({ ok: true, iss: "https://health.example.org" });
  });

  it("falls back to NEXT_PUBLIC_APP_URL", () => {
    expect(
      resolveHealthCardIssuer({ NEXT_PUBLIC_APP_URL: "https://h.example" }),
    ).toEqual({ ok: true, iss: "https://h.example" });
  });

  it("refuses plain http", () => {
    expect(
      resolveHealthCardIssuer({ APP_URL: "http://192.168.1.10:3000" }),
    ).toEqual({ ok: false, reason: "not_https" });
  });

  it("refuses when nothing is configured, never reading a request host", () => {
    expect(resolveHealthCardIssuer({})).toEqual({
      ok: false,
      reason: "not_configured",
    });
    expect(resolveHealthCardIssuer({ APP_URL: "not a url" })).toEqual({
      ok: false,
      reason: "not_configured",
    });
  });
});
