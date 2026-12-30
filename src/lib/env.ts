/**
 * Reading operator configuration from the environment.
 *
 * `docker-compose.yml` forwards its whitelist as `"${NAME:-}"`, so on a
 * compose stack every listed variable the operator did not set arrives as
 * the EMPTY STRING, not as an absent key. An empty string is not nullish,
 * which means a nullish fallback (`??`) on a raw read keeps the empty string and the
 * fallback never applies: an OAuth `redirect_uri=""`, a weather client
 * with an empty base URL, a geo lookup against a relative path.
 *
 * Every read with a fallback goes through this module instead. A value that
 * is missing, empty, or only whitespace counts as unset. The guard
 * `src/__tests__/env-empty-is-unset-guard.test.ts` refuses a `??` fallback
 * written directly against a raw read anywhere else in `src/`.
 *
 * Server-side only. `NEXT_PUBLIC_*` values read in client components must
 * stay literal property reads on `process.env` so Next.js can inline them at
 * build time; those use `||` directly.
 */

/** The trimmed value of `name`, or `undefined` when it is unset or blank. */
export function envValue(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** The trimmed value of `name`, or `fallback` when it is unset or blank. */
export function envOr(name: string, fallback: string): string {
  return envValue(name) ?? fallback;
}

type Env = Readonly<Record<string, string | undefined>>;

const warned = new Set<string>();

/** Says once per variable that its value was not usable, and what applies. */
function warnUnusable(name: string, expected: string, used: unknown): void {
  if (warned.has(name)) return;
  warned.add(name);
  const applies =
    used === true
      ? "treated as true"
      : used === false
        ? "treated as false"
        : used === null
          ? "ignored"
          : `using ${String(used)}`;
  // The value itself is not printed: it may be a secret in the wrong line.
  console.warn(`[env] ${name} must be ${expected}; ${applies}.`);
}

const TRUE_WORDS = new Set(["1", "true", "yes", "on", "enabled"]);
const FALSE_WORDS = new Set(["0", "false", "no", "off", "disabled"]);

/**
 * A switch: `1`, `true`, `yes`, `on`, `enabled` and `0`, `false`, `no`, `off`,
 * `disabled`, in any case. Unset is `unset` (off unless named). Any other
 * value is not guessed at: the boot or worker log says so once and
 * `unreadable` applies (`unset` unless named). A switch that protects data or
 * keeps something on the host names its safe side there, so a typo never
 * picks the other one.
 */
export function envFlag<T = boolean>(
  name: string,
  options: { unset?: boolean | T; unreadable?: boolean | T; env?: Env } = {},
): boolean | T {
  const { unset = false, unreadable = unset, env = process.env } = options;
  const word = env[name]?.trim().toLowerCase();
  if (!word) return unset;
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  warnUnusable(name, "true or false", unreadable);
  return unreadable;
}

/**
 * A switch that opens something (a trusted header, plain HTTP, demo mode) and
 * is on for one exact word only. Any other word stays off, and the log says
 * so: an update must not open what a stray value left closed.
 */
export function envExactly(name: string, word: string): boolean {
  const value = envValue(name);
  if (value === word) return true;
  if (value && !FALSE_WORDS.has(value.toLowerCase()))
    warnUnusable(name, `exactly "${word}" to be on`, false);
  return false;
}

const UNIT_MS = { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 };
type EnvUnit = keyof typeof UNIT_MS;
const UNIT_WORDS: readonly [EnvUnit, RegExp][] = [
  ["ms", /^(ms|millis|milliseconds?)$/],
  ["s", /^(s|secs?|seconds?)$/],
  ["min", /^(m|mins?|minutes?)$/],
  ["h", /^(h|hrs?|hours?)$/],
  ["d", /^(d|days?)$/],
];

/**
 * A number: whole, or with a decimal point where `fraction` allows one. With
 * `unit` the value may name a unit of time (`60s`, `2 min`, `30 days`) and is
 * converted; without a unit it counts in `unit`. The whole value has to read
 * as a number: `parseInt` took "60s" for 60 milliseconds and "12 months" for
 * twelve days.
 *
 * Outside `min` and `max` the `fallback` applies, or the nearer bound with
 * `clamp`. A value that is no number gives `unreadable` (`fallback` unless
 * named). Both say so once in the log.
 */
export function envNumber<F extends number | null>(
  name: string,
  options: {
    fallback: F;
    unreadable?: number;
    min?: number;
    max?: number;
    clamp?: boolean;
    fraction?: boolean;
    unit?: EnvUnit;
    env?: Env;
  },
): number | F {
  const {
    min = 0,
    max = Number.MAX_SAFE_INTEGER,
    unit,
    env = process.env,
  } = options;
  const fallback: F = options.fallback;
  const unreadable: number | F = options.unreadable ?? fallback;
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  const kind = options.fraction ? "a number" : "a whole number";
  const expected = `${kind}${unit ? ` of ${unit}, or one with its unit` : ""}`;

  const match = /^([+-]?\d{1,15}(?:\.\d{1,9})?) ?([a-z]{0,12})$/.exec(raw);
  const named = match?.[2]
    ? UNIT_WORDS.find(([, words]) => words.test(match[2]!))?.[0]
    : unit;
  const factor = unit && named ? UNIT_MS[named] / UNIT_MS[unit] : 1;
  const value = match ? Number(match[1]) * factor : Number.NaN;
  if (
    !match ||
    (match[2] && !(unit && named)) ||
    !(options.fraction || Number.isInteger(value))
  ) {
    warnUnusable(name, expected, unreadable);
    return unreadable;
  }
  if (value >= min && value <= max) return value;
  const used = options.clamp ? Math.min(max, Math.max(min, value)) : fallback;
  const range =
    max === Number.MAX_SAFE_INTEGER ? `at least ${min}` : `${min} to ${max}`;
  warnUnusable(name, `${expected}, ${range}`, used);
  return used;
}
