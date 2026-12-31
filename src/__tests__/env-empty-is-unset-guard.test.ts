/**
 * Structural guard: an environment variable with a fallback is read through
 * `src/lib/env.ts`, never as `process.env.NAME ?? fallback`.
 *
 * ## The failure this freezes
 *
 * `docker-compose.yml` forwards its whitelist as `"${NAME:-}"`, so every
 * listed variable the operator left unset arrives as the empty string. `??`
 * only replaces `null` and `undefined`, so the empty string wins and the
 * fallback never applies. On a stock compose stack that sent Withings an
 * OAuth `redirect_uri=""`, handed the weather client an empty base URL
 * (`ERR_INVALID_URL` on every fetch) and pointed the IP geo lookup at a
 * relative path. The same shape with a method in between,
 * `process.env.NAME?.replace(...) ?? fallback`, fails the same way.
 *
 * ## What it proves and what it does not
 *
 * It proves no source file under `src/` writes a nullish fallback directly
 * against a `process.env` read. It does not see a read stored in a local
 * first and defaulted later (`const x = process.env.NAME; x ?? y`); those
 * stay a review question. `||` is allowed: it already treats the empty
 * string as unset, and client components need a literal
 * `process.env.NEXT_PUBLIC_X` for build-time inlining.
 *
 * The second half refuses a switch or a number read by hand. A comparison
 * with one word took `False`, `0`, `no` and `off` for "not false", so the
 * switch that keeps raw samples left the irreversible fold running, and
 * `parseInt` took "60s" for sixty milliseconds. `envFlag` and `envNumber`
 * read every spelling, and name the side an unreadable value takes.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/**
 * `process.env.NAME` or `process.env["NAME"]`, optionally followed by
 * optional-chained calls such as `?.trim()` or `?.replace(/x/, "")`, then
 * `??` across any whitespace including a line break.
 */
const NULLISH_ENV_FALLBACK =
  /process\.env(?:\.[A-Za-z_][A-Za-z0-9_]*|\[\s*["'`][A-Za-z_][A-Za-z0-9_]*["'`]\s*\])(?:\?\.[A-Za-z_]+\((?:[^()]|\([^()]*\))*\))*\s*\?\?/g;

function sourceFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter((rel) => !rel.startsWith("generated/"))
    .filter((rel) => !rel.includes("__tests__"))
    .filter((rel) => !rel.endsWith(".test.ts") && !rel.endsWith(".test.tsx"))
    .filter((rel) => rel !== "lib/env.ts");
}

function offenders(): string[] {
  return sourceFiles().filter((rel) => {
    const src = readFileSync(join(SRC, rel), "utf8");
    return [...src.matchAll(NULLISH_ENV_FALLBACK)].length > 0;
  });
}

describe("an empty environment variable counts as unset", () => {
  it("T1 — the matcher catches every shape it claims to", () => {
    const shapes = [
      `const a = process.env.FOO ?? "x";`,
      `const b = process.env.FOO\n    ?? "x";`,
      `const c = process.env["FOO"] ?? "x";`,
      `const d = process.env.FOO?.replace(/\\/$/, "") ?? "x";`,
      `const e = process.env.FOO?.trim()?.toLowerCase() ?? "x";`,
    ];
    for (const shape of shapes) {
      expect(
        [...shape.matchAll(NULLISH_ENV_FALLBACK)].length,
        shape,
      ).toBeGreaterThan(0);
    }
    for (const allowed of [
      `const f = process.env.FOO || "x";`,
      `const g = envOr("FOO", "x");`,
      `const h = process.env.FOO === "1" ? a ?? b : c;`,
    ]) {
      expect([...allowed.matchAll(NULLISH_ENV_FALLBACK)], allowed).toEqual([]);
    }
  });

  it("T2 — no source file defaults a process.env read with ??", () => {
    expect(
      offenders(),
      "Read these through envValue/envOr/envFlag from @/lib/env. Compose " +
        "passes an unset variable as the empty string, and ?? keeps it.",
    ).toEqual([]);
  });

  it("T3 — the sweep read the tree and the matcher fires on real source", () => {
    // An empty offender list proves nothing if the narrowed walk found no
    // files, or if the matcher no longer fires on what the tree actually
    // holds. Floor the narrowed set, then put the pre-fix read back into the
    // redirect-URI helper every client uses and require the matcher to find it there.
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(2400);
    expect(files).toContain("lib/integrations/oauth-kit/redirect-uri.ts");
    const real = readFileSync(
      join(SRC, "lib/integrations/oauth-kit/redirect-uri.ts"),
      "utf8",
    );
    expect([...real.matchAll(NULLISH_ENV_FALLBACK)]).toEqual([]);
    const reverted = real.replace(
      /envOr\(envVar,/,
      "process.env.WITHINGS_REDIRECT_URI ?? (",
    );
    expect(reverted).not.toBe(real);
    expect([...reverted.matchAll(NULLISH_ENV_FALLBACK)].length).toBeGreaterThan(
      0,
    );
  });
});

const READ = String.raw`(?:process\.env|\benv)(?:\.[A-Z][A-Z0-9_]*|\[[^\]]+\])`;
const CALLS = String.raw`(?:\s*(?:\?\?\s*"[^"]*"\)|\?\?\s*""|\??\.[a-zA-Z]+\(\)))*`;
const SWITCH_WORD = String.raw`\s*[!=]==\s*["'](?:true|false|1|0|yes|no|on|off)["']`;
const NUMBER_CALL = String.raw`\b(?:Number\.)?(?:parseInt|parseFloat)\(\s*|\bNumber\(\s*`;

/** Every hand-made reading of a switch or a number in `source`. */
function handReadings(source: string): string[] {
  const direct = [
    new RegExp(`${READ}${CALLS}${SWITCH_WORD}`, "g"),
    new RegExp(`(?:${NUMBER_CALL})\\(?${READ}`, "g"),
  ].flatMap((re) => [...source.matchAll(re)].map((m) => m[0]));
  // The same through a local: `const raw = process.env.X; parseInt(raw, 10)`.
  const locals = [
    ...source.matchAll(
      new RegExp(`const (\\w+)(?:: [^=;]+)? =\\s*\\(?${READ}[^;]*;`, "g"),
    ),
  ].flatMap((m) =>
    [
      new RegExp(`\\b${m[1]}${CALLS}${SWITCH_WORD}`),
      new RegExp(`(?:${NUMBER_CALL})${m[1]}\\b`),
    ]
      .map((re) => re.exec(source.slice(m.index, m.index + 700))?.[0])
      .filter((hit) => hit !== undefined),
  );
  return [...direct, ...locals];
}

/** Read by hand on purpose. */
const HAND_READ: Record<string, string> = {
  "lib/ai/local-host-allowlist.ts":
    "a host list whose retired form was the word true",
};

describe("a switch or a number from the environment", () => {
  it("T4 — the matcher catches the readings it replaced", () => {
    for (const shape of [
      `if (process.env.DEMO_MODE === "true") {`,
      `return env.DENSE_INTRADAY_RETENTION_ENABLED === "false";`,
      `process.env.SMTP_SECURE?.trim().toLowerCase() === "true"`,
      `(env.PUSH_RELAY_MODE ?? "allowed").trim() !== "off"`,
      `parseInt(process.env.LOG_SLOW_THRESHOLD_MS || "3000", 10)`,
      `const raw = process.env.X;\n  const parsed = Number.parseInt(raw, 10);`,
      `const v = process.env[name]?.trim();\n  return v === "1";`,
    ]) {
      expect(handReadings(shape), shape).not.toEqual([]);
    }
    for (const allowed of [
      `process.env.NODE_ENV === "production"`,
      `envFlag("OIDC_ONLY")`,
      `const raw = process.env.X;\n  return raw;`,
    ]) {
      expect(handReadings(allowed), allowed).toEqual([]);
    }
  });

  it("T5 — is read through envFlag or envNumber everywhere", () => {
    const found = Object.fromEntries(
      sourceFiles()
        .map(
          (rel) =>
            [rel, handReadings(readFileSync(join(SRC, rel), "utf8"))] as const,
        )
        .filter(([, hits]) => hits.length > 0),
    );
    for (const rel of Object.keys(HAND_READ)) {
      expect(found, `${rel} no longer needs its entry`).toHaveProperty([rel]);
      delete found[rel];
    }
    expect(found).toEqual({});
  });
});
