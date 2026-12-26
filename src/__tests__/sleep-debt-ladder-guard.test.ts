/**
 * Structural guard: every reader of the sleep debt hands on the debt the
 * `sleepDebt` source ladder resolves (`loadNativeSleepDebt`).
 *
 * The sleep page, the dashboard and the Coach passed the device's debt to
 * `computeSleepRhythmFromNights`; the readiness part called the computed
 * balance on its own, so a WHOOP account lost readiness points against a debt
 * the sleep page did not show. A call that leaves the native argument out
 * falls back to the computed balance without a word, so this counts the
 * arguments of every production call: `computeSleepDebt` is called only from
 * the two functions that receive the resolution, and both of those are always
 * called with it.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** Where the computed balance may be taken, each beside the device's debt. */
const BALANCE_CALLERS = new Set([
  "lib/insights/derived/sleep-debt.ts",
  "lib/insights/derived/sleep-rhythm.ts",
  "lib/insights/derived/readiness-factors.ts",
]);

/** The receivers, and the argument position of the resolved debt. */
const RECEIVERS: Record<string, number> = {
  computeSleepRhythmFromNights: 3,
  sleepDebtFactor: 4,
};

/** The argument count of each call of `name` in `text` (definitions skipped). */
function callArgCounts(text: string, name: string): number[] {
  const counts: number[] = [];
  const re = new RegExp(`(?<!function\\s)\\b${name}\\s*\\(`, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let depth = 0;
    let args = 0;
    let sawToken = false;
    for (let i = m.index + m[0].length; i < text.length; i += 1) {
      const c = text[i];
      if (c === "(" || c === "[" || c === "{") depth += 1;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) break;
        depth -= 1;
      } else if (c === "," && depth === 0) {
        args += 1;
        sawToken = false;
        continue;
      }
      if (!/\s/.test(c)) sawToken = true;
    }
    counts.push(args + (sawToken ? 1 : 0));
  }
  return counts;
}

function productionFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 }).filter(
    (file) =>
      !file.startsWith("generated/") &&
      !file.includes("__tests__/") &&
      !/\.test\.tsx?$/.test(file),
  );
}

describe("one sleep debt", () => {
  it("the argument counter counts top-level arguments", () => {
    expect(
      callArgCounts("sleepDebtFactor(a, f(b, c), [d, e])", "sleepDebtFactor"),
    ).toEqual([3]);
    expect(
      callArgCounts(
        "sleepDebtFactor(\n  a,\n  b,\n  c,\n  d,\n)",
        "sleepDebtFactor",
      ),
    ).toEqual([4]);
    expect(
      callArgCounts("export function sleepDebtFactor(a, b)", "sleepDebtFactor"),
    ).toEqual([]);
  });

  it("the computed balance is taken only beside the device's debt", () => {
    const callers = productionFiles().filter((file) =>
      /\bcomputeSleepDebt\s*\(/.test(
        stripComments(readSourceText(join(SRC, file))),
      ),
    );
    expect(callers.length).toBeGreaterThan(0);
    expect(callers.filter((file) => !BALANCE_CALLERS.has(file))).toEqual([]);
  });

  it("every reader passes the resolved debt on", () => {
    const short: string[] = [];
    let calls = 0;
    for (const file of productionFiles()) {
      const text = stripComments(readSourceText(join(SRC, file)));
      for (const [name, needed] of Object.entries(RECEIVERS)) {
        for (const count of callArgCounts(text, name)) {
          calls += 1;
          if (count < needed) short.push(`${file} ${name}(${count} args)`);
        }
      }
    }
    // sleep-rhythm, the dashboard, the Coach and readiness.
    expect(calls).toBeGreaterThanOrEqual(4);
    expect(short).toEqual([]);
  });
});
