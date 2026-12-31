import { redactSensitiveFields } from "@/lib/observability/redact-payload";
import { describe, expect, it } from "vitest";
import { redactSecrets, redactOptional, PATH_SECRET_PATHS } from "../redact";

describe("redactSecrets", () => {
  it("cuts the prefilled bug report out of a query compiler crash", () => {
    // The shape Prisma gives `PrismaClientRustPanicError`: the crash, the
    // sentence, then a link holding its debug log with statement parameters.
    const message = [
      "Invalid `prisma.document.create()` invocation: unreachable",
      "",
      "This is a non-recoverable error which probably happens when the Prisma Query Engine has a panic.",
      "",
      "https://github.com/prisma/prisma/issues/new?body=Logs%0Amade-up-note-text",
      "",
      "If you want the Prisma team to look into it, please open the link above",
      "    at Object.create (/app/server.js:1:1)",
    ].join("\n");
    const out = redactSecrets(message);
    expect(out).not.toContain("made-up-note-text");
    expect(out).toContain("unreachable");
    expect(out).toContain("[crash report removed]");
    expect(out).toContain("at Object.create (/app/server.js:1:1)");
  });

  it("redacts a Garmin Personal API key header", () => {
    expect(redactSecrets("Authorization: ApiKey made-up-key-0001")).toBe(
      "Authorization: ApiKey [REDACTED]",
    );
  });

  it("redacts Bearer tokens", () => {
    expect(redactSecrets("Authorization: Bearer hlk_abc123def456")).toBe(
      "Authorization: Bearer [REDACTED]",
    );
    expect(redactSecrets("auth=Bearer  whitespace_token")).toBe(
      "auth=Bearer [REDACTED]",
    );
  });

  it("redacts Telegram bot tokens in path-style URLs", () => {
    expect(
      redactSecrets(
        "fetch failed: https://api.telegram.org/bot1234567890:AAEhBP-w-secret/sendMessage",
      ),
    ).toBe("fetch failed: https://api.telegram.org/bot[REDACTED]/sendMessage");
  });

  it("redacts query-string secrets", () => {
    expect(redactSecrets("Withings webhook ?secret=abc123 failed")).toBe(
      "Withings webhook ?secret=[REDACTED] failed",
    );
    expect(redactSecrets("OAuth ?code=xyz&state=abc")).toBe(
      "OAuth ?code=[REDACTED]&state=abc",
    );
    expect(redactSecrets("api?api_key=secret")).toBe("api?api_key=[REDACTED]");
    // v1.7.0 — health-insurance identity in a stray query string.
    expect(redactSecrets("profile ?kvnr=A123456780 saved")).toBe(
      "profile ?kvnr=[REDACTED] saved",
    );
    expect(redactSecrets("export ?insuranceNumber=A123456780&days=30")).toBe(
      "export ?insuranceNumber=[REDACTED]&days=30",
    );
    // v1.12.2 — one-time WHOOP connect ticket in the connect URL.
    expect(
      redactSecrets(
        "GET /api/whoop/connect?ticket=abc_DEF-123&return_scheme=x",
      ),
    ).toBe("GET /api/whoop/connect?ticket=[REDACTED]&return_scheme=x");
  });

  it("redacts OpenAI and Anthropic API keys", () => {
    expect(redactSecrets("error: invalid key sk-1234567890abcdefABCDEF")).toBe(
      "error: invalid key [REDACTED]",
    );
    expect(
      redactSecrets("Authorization: Bearer sk-ant-api03-xyzABC_42-token"),
    ).toBe("Authorization: Bearer [REDACTED]");
    // Standalone Anthropic key (no Bearer prefix) — make sure the sk-ant-
    // path matches independently of the Bearer rule.
    expect(redactSecrets("body={apiKey: sk-ant-abcDEF123_-}")).toBe(
      "body={apiKey: [REDACTED]}",
    );
  });

  it("leaves non-secret-shaped strings alone", () => {
    expect(redactSecrets("HTTP 503 from upstream")).toBe(
      "HTTP 503 from upstream",
    );
    expect(redactSecrets("user-7 measurement saved")).toBe(
      "user-7 measurement saved",
    );
  });

  // v1.4.6 P11 hardening: the original `/sk-(?:ant-)?[A-Za-z0-9_-]+/`
  // regex over-matched any word ending in `sk-…`, redacting common
  // English compounds in error messages and PR descriptions. v1.5
  // tightens the regex to require a non-alphanumeric prefix so the
  // `sk-` token must actually start a secret.
  it("does NOT redact common English compounds containing 'sk-'", () => {
    expect(redactSecrets("task-force ABC")).toBe("task-force ABC");
    expect(redactSecrets("risk-management note")).toBe("risk-management note");
    expect(redactSecrets("disk-io 1234")).toBe("disk-io 1234");
    // Mid-word matches must also be ignored (the `sk-` is preceded by a
    // letter / digit, so it's part of an identifier, not a secret).
    expect(redactSecrets("workflow:risk-management")).toBe(
      "workflow:risk-management",
    );
    expect(redactSecrets("e2e_disk-io_check")).toBe("e2e_disk-io_check");
  });

  it("still redacts genuine sk- and sk-ant- API keys", () => {
    // Start of string.
    expect(redactSecrets("sk-1234567890abcdef")).toBe("[REDACTED]");
    expect(redactSecrets("sk-ant-1234567890abcdef")).toBe("[REDACTED]");
    // Preceded by whitespace, equals, brace, comma, etc. — the
    // non-alphanumeric-prefix requirement.
    expect(redactSecrets("apiKey=sk-1234567890abcdef end")).toBe(
      "apiKey=[REDACTED] end",
    );
    expect(redactSecrets("OPENAI_API_KEY=sk-prod-abcDEF123456789012")).toBe(
      "OPENAI_API_KEY=[REDACTED]",
    );
    // Trailing context preserved, leading separator preserved.
    expect(redactSecrets(",sk-1234567890abcdef,")).toBe(",[REDACTED],");
  });

  it("redacts standalone HealthLog native API tokens (hlk_ / hlr_)", () => {
    // Start of string.
    expect(
      redactSecrets("hlk_abc123def4567890abcdef1234567890ABCDEF1234567890abcd"),
    ).toBe("[REDACTED]");
    expect(
      redactSecrets("hlr_abc123def4567890abcdef1234567890ABCDEF1234567890abcd"),
    ).toBe("[REDACTED]");
    // Preceded by separator, leading separator preserved.
    expect(
      redactSecrets(
        "refresh: hlr_abc123def4567890abcdef1234567890ABCDEF1234567890abcd end",
      ),
    ).toBe("refresh: [REDACTED] end");
    expect(
      redactSecrets('{"token": "hlk_0123456789abcdef0123456789abcdef0123"}'),
    ).toBe('{"token": "[REDACTED]"}');
  });

  it.each([
    ["an invite token", `hlv_${"0a".repeat(32)}`],
    ["a managed-profile handover token", `hlp_${"0a".repeat(32)}`],
    ["a cycle calendar-feed token", `hlf_${"0a".repeat(24)}`],
    ["a session secret", `hls_${"ab".repeat(32)}`],
    ["an elevation", `hle_${"cd".repeat(32)}`],
    ["a native sign-in handoff code", `hlh_${"Ab9_-".repeat(9)}Ab`],
    ["an MCP refresh token", `hlrt_${"x".repeat(40)}`],
  ])("redacts %s wherever it appears", (_label, token) => {
    expect(redactSecrets(`code=${token} next`)).not.toContain(token);
    expect(redactSecrets(`value: ${token}`)).toBe("value: [REDACTED]");
  });

  it("does NOT redact non-token strings starting with `hl`", () => {
    expect(redactSecrets("html_render finished")).toBe("html_render finished");
    expect(redactSecrets("healthcheck ok")).toBe("healthcheck ok");
    // Too-short trailing hex — keep as-is.
    expect(redactSecrets("hlk_short")).toBe("hlk_short");
  });

  it("handles multiple secrets in one string", () => {
    // Bearer matches `\S+` so it greedily consumes `hlk_x;` — that's
    // safe (over-redaction is fine when the alternative is leaking).
    expect(redactSecrets("Bearer hlk_x bot999:tok ?code=abc123")).toBe(
      "Bearer [REDACTED] bot[REDACTED] ?code=[REDACTED]",
    );
  });

  // v1.4.25: `WITHINGS_WEBHOOK_SECRET` travels as the trailing
  // path segment on `/api/withings/webhook/<secret>`. The Wide Event
  // builder feeds `http.path` and `http.route` through `redactSecrets`,
  // so the path-segment rule must rewrite the secret to `[REDACTED]`
  // before stdout / ring-buffer / Loki egress.
  describe("path-segment secret redaction", () => {
    it("registers the Withings webhook prefix in PATH_SECRET_PATHS", () => {
      expect(PATH_SECRET_PATHS.map((entry) => entry.prefix)).toContain(
        "/api/withings/webhook/",
      );
    });

    it("redacts the Withings webhook secret segment", () => {
      expect(redactSecrets("/api/withings/webhook/test-secret")).toBe(
        "/api/withings/webhook/[REDACTED]",
      );
      expect(
        redactSecrets(
          "/api/withings/webhook/abc123_DEADBEEF-cafe.0123456789abcdef",
        ),
      ).toBe("/api/withings/webhook/[REDACTED]");
    });

    it("preserves trailing path segments after the secret", () => {
      expect(redactSecrets("/api/withings/webhook/test-secret/")).toBe(
        "/api/withings/webhook/[REDACTED]/",
      );
      expect(redactSecrets("/api/withings/webhook/test-secret/verify")).toBe(
        "/api/withings/webhook/[REDACTED]/verify",
      );
    });

    it("preserves query strings after the secret segment", () => {
      // Note: the existing query-string rule then redacts the
      // `?secret=…` payload too; both layers compose.
      expect(redactSecrets("/api/withings/webhook/test-secret?retries=2")).toBe(
        "/api/withings/webhook/[REDACTED]?retries=2",
      );
    });

    it("redacts an absolute URL form (origin + path-segment secret)", () => {
      expect(
        redactSecrets(
          "https://app.healthlog.dev/api/withings/webhook/super-secret",
        ),
      ).toBe("https://app.healthlog.dev/api/withings/webhook/[REDACTED]");
    });

    it("leaves the legacy query-string webhook form alone (no path-segment secret)", () => {
      // `/api/withings/webhook` (no trailing segment) keeps shape; the
      // `?secret=` rule scrubs the query payload via the existing rule.
      expect(redactSecrets("/api/withings/webhook?secret=abc123")).toBe(
        "/api/withings/webhook?secret=[REDACTED]",
      );
      expect(redactSecrets("/api/withings/webhook")).toBe(
        "/api/withings/webhook",
      );
    });

    it("does not over-redact sibling routes that share the prefix root", () => {
      // Sibling paths (`/api/withings/measure`, `/api/withings/auth`)
      // must not match the webhook-specific prefix.
      expect(redactSecrets("/api/withings/measure/123")).toBe(
        "/api/withings/measure/123",
      );
      expect(redactSecrets("/api/withings/auth/callback")).toBe(
        "/api/withings/auth/callback",
      );
    });

    // v1.11.0 — the raw `hls_` clinician share token rides as
    // the trailing path segment of `/c/<token>`. It must be scrubbed from
    // `http.path` / `http.route` before the Wide Event leaves the process.
    // v1.42 (#959) — the handover link `/claim/<hlp_token>`.
    it("registers the handover-link prefix in PATH_SECRET_PATHS", () => {
      expect(PATH_SECRET_PATHS.map((entry) => entry.prefix)).toContain(
        "/claim/",
      );
    });

    it("redacts any segment on the handover-link path, token-shaped or not", () => {
      expect(redactSecrets(`/claim/hlp_${"ab".repeat(32)}`)).toBe(
        "/claim/[REDACTED]",
      );
      expect(redactSecrets("/claim/not-yet-a-token")).toBe("/claim/[REDACTED]");
    });

    it("redacts the handover token in the claim page's query string", () => {
      expect(redactSecrets(`/auth/claim?token=hlp_${"ab".repeat(32)}`)).toBe(
        "/auth/claim?token=[REDACTED]",
      );
    });

    it("redacts the handover token in an absolute URL by its shape", () => {
      const token = `hlp_${"cd".repeat(32)}`;
      expect(
        redactSecrets(`https://app.healthlog.dev/claim/${token}`),
      ).not.toContain(token);
    });

    it("keeps the claim API routes' own path segments readable", () => {
      expect(redactSecrets("/api/auth/claim/preview")).toBe(
        "/api/auth/claim/preview",
      );
      expect(redactSecrets("/api/auth/claim")).toBe("/api/auth/claim");
      // v1.43 (#959) — the single-sign-on start and its landing carry no
      // credential in the URL, and stay readable.
      expect(redactSecrets("/api/auth/claim/sso")).toBe("/api/auth/claim/sso");
      expect(redactSecrets("/api/auth/oidc/login?intent=claim")).toBe(
        "/api/auth/oidc/login?intent=claim",
      );
      expect(redactSecrets("/auth/claim?error=claim_expired")).toBe(
        "/auth/claim?error=claim_expired",
      );
    });

    it("redacts the handover token in a single-sign-on claim body", () => {
      const token = `hlp_${"ef".repeat(32)}`;
      const excerpt = JSON.stringify(
        redactSensitiveFields({ token, username: "robin" }),
      );
      expect(excerpt).not.toContain(token);
      expect(excerpt).toContain("robin");
      expect(redactSecrets(JSON.stringify({ token }))).not.toContain(token);
    });

    it("registers the clinician share-view prefix in PATH_SECRET_PATHS", () => {
      expect(PATH_SECRET_PATHS.map((entry) => entry.prefix)).toContain("/c/");
    });

    it("redacts the share token in the `/c/<token>` path", () => {
      expect(
        redactSecrets(
          "/c/hls_0123456789abcdef0123456789abcdef0123456789abcdef",
        ),
      ).toBe("/c/[REDACTED]");
    });

    it("redacts the share token in an absolute URL form", () => {
      expect(
        redactSecrets(
          "https://app.healthlog.dev/c/hls_0123456789abcdef0123456789abcdef0123456789abcdef",
        ),
      ).toBe("https://app.healthlog.dev/c/[REDACTED]");
    });

    it("redacts the share token even with a trailing query string", () => {
      expect(redactSecrets("/c/hls_deadbeef?print=1")).toBe(
        "/c/[REDACTED]?print=1",
      );
    });
  });
});

describe("redactOptional", () => {
  it("returns undefined for undefined input", () => {
    expect(redactOptional(undefined)).toBeUndefined();
  });

  it("redacts when present", () => {
    expect(redactOptional("Bearer x")).toBe("Bearer [REDACTED]");
  });
});

describe("notification quick-answer token in the path", () => {
  it("scrubs the signed action token from the path and a full URL", () => {
    const token = "na1.user_1.mood-good.1760000000000.bm9uY2U.c2lnbmF0dXJl";
    expect(redactSecrets(`/api/notifications/action/${token}`)).toBe(
      "/api/notifications/action/[REDACTED]",
    );
    expect(
      redactSecrets(
        `POST https://health.example/api/notifications/action/${token}`,
      ),
    ).toBe("POST https://health.example/api/notifications/action/[REDACTED]");
    expect(PATH_SECRET_PATHS.map((p) => p.prefix)).toContain(
      "/api/notifications/action/",
    );
  });
});

describe("cycle calendar-feed token in the path (#1350)", () => {
  const token = `hlf_${"5b".repeat(24)}`;

  it("scrubs the feed token from the path, with or without .ics", () => {
    expect(redactSecrets(`/api/cycle/feed/${token}`)).toBe(
      "/api/cycle/feed/[REDACTED]",
    );
    expect(redactSecrets(`/api/cycle/feed/${token}.ics`)).toBe(
      "/api/cycle/feed/[REDACTED]",
    );
    expect(
      redactSecrets(`GET https://health.example/api/cycle/feed/${token}.ics`),
    ).toBe("GET https://health.example/api/cycle/feed/[REDACTED]");
    expect(PATH_SECRET_PATHS.map((p) => p.prefix)).toContain(
      "/api/cycle/feed/",
    );
  });

  it("leaves the management namespace readable", () => {
    // A different segment, so the feed prefix (ending in `/`) never reaches
    // it: an operator reading the logs still sees which management verb ran.
    expect(redactSecrets("/api/cycle/feed-subscription")).toBe(
      "/api/cycle/feed-subscription",
    );
    expect(redactSecrets("/api/cycle/feed-subscription/rotate")).toBe(
      "/api/cycle/feed-subscription/rotate",
    );
  });
});

/**
 * Prisma prints a failed call, arguments and all, into its error message and
 * stack. Those went to the logs and to the operator's GlitchTip with a
 * measurement's value or a note's text inside.
 */
describe("redactSecrets — a Prisma call's printed arguments", () => {
  const message = [
    "",
    "Invalid `prisma.measurement.create()` invocation:",
    "",
    "{",
    "  data: {",
    '    type: "BLOOD_PRESSURE_SYS",',
    "    value: 187,",
    '    note: "felt dizzy after the argument",',
    "+   userId: String",
    "  }",
    "}",
    "",
    "Argument `userId` is missing.",
  ].join("\n");

  it("keeps the call and the reason and drops the arguments", () => {
    const out = redactSecrets(message);
    expect(out).toContain("Invalid `prisma.measurement.create()` invocation");
    expect(out).toContain("[query arguments removed]");
    expect(out).toContain("Argument `userId` is missing.");
    expect(out).not.toContain("187");
    expect(out).not.toContain("dizzy");
  });

  it("keeps the stack frames after the arguments", () => {
    const stack = `PrismaClientValidationError: ${message}\n    at Mn (/app/.next/server/chunks/1.js:1:2)\n    at async POST (/app/.next/server/app/api/measurements/route.js:3:4)`;
    const out = redactSecrets(stack);
    expect(out).not.toContain("dizzy");
    expect(out).toContain("    at async POST");
  });

  it("drops a reason line that is not one of the field-naming forms", () => {
    const out = redactSecrets(
      'Invalid `prisma.note.update()` invocation in\n/app/x.js:1:1\n\n→ 1 prisma.note.update({ data: { text: "private" } })\n\nprivate text echoed back',
    );
    expect(out).not.toContain("private");
  });

  it("leaves every other message alone", () => {
    expect(redactSecrets("plain failure at step 3")).toBe(
      "plain failure at step 3",
    );
  });
});

describe("redactSecrets — the native sign-in's https return (#163)", () => {
  it("scrubs the one-time code and the second-factor ticket from its address", () => {
    const out = redactSecrets(
      "https://h.example/auth/native-return?mfa_ticket=AbC123_-x&methods=totp",
    );
    expect(out).toContain("mfa_ticket=[REDACTED]");
    expect(out).not.toContain("AbC123_-x");
    expect(out).toContain("methods=totp");
    expect(
      redactSecrets("/auth/native-return?code=hlh_abcdef0123456789"),
    ).not.toContain("hlh_abcdef0123456789");
  });

  describe("Apple Wallet's pass web service (v1.50)", () => {
    it("scrubs the ApplePass header value", () => {
      const token = "ab".repeat(32);
      expect(redactSecrets(`authorization: ApplePass ${token}`)).toBe(
        "authorization: ApplePass [REDACTED]",
      );
    });

    it("scrubs the device library id and keeps the rest of the path", () => {
      expect(
        redactSecrets(
          "/api/wallet/apple/v1/devices/a1b2c3d4e5/registrations/pass.dev.healthlog.emergency/6f1d2c3b-4a59-4687-9a0b-1c2d3e4f5a6b",
        ),
      ).toBe(
        "/api/wallet/apple/v1/devices/[REDACTED]/registrations/pass.dev.healthlog.emergency/6f1d2c3b-4a59-4687-9a0b-1c2d3e4f5a6b",
      );
    });
  });
});
