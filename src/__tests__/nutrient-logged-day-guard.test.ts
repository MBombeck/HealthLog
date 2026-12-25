/**
 * A folded nutrient day counts only when it was recorded
 * (`isNutrientDayLogged` in `src/lib/nutrients/period-summary.ts`): a Health
 * Connect zero on a day without energy says nothing was recorded. The
 * dashboard tiles, the correlation channels and the energy balance folded
 * day rows without the rule, so such a day read as 0 mL or 0 kcal there
 * while the nutrients page left it out. Every file that folds nutrient days
 * now reads its days through the rule, or is listed below with its reason.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const FOLDS = /\bfoldNutrientDays?\(/;
const RULE = /\b(?:isNutrientDayLogged|loggedNutrientDayTotals)\(/;

const EXEMPT = [
  // The fold itself.
  "lib/nutrients/day-total.ts",
  // One day's split, which leaves a zero total out.
  "lib/day/nutrients.ts",
  // Picks the winning source of a day, not its amount.
  "lib/nutrition/meals/read.ts",
];

function folding(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter((p) => p.startsWith("lib/") || p.startsWith("app/"))
    .filter((p) => !p.includes("__tests__") && !/\.test\.tsx?$/.test(p))
    .filter((p) => FOLDS.test(stripComments(readSourceText(join(SRC, p)))))
    .sort();
}

describe("a folded nutrient day counts only when it was recorded", () => {
  it("every file that folds nutrient days reads them through the rule", () => {
    const found = requireFloor("nutrient day folds", folding(), 5);
    expect(found).toContain("lib/nutrients/read.ts");
    const offenders = found.filter(
      (p) =>
        !EXEMPT.includes(p) &&
        !RULE.test(stripComments(readSourceText(join(SRC, p)))),
    );
    expect(
      offenders,
      "Read nutrient days through loggedNutrientDayTotals() or isNutrientDayLogged() (src/lib/nutrients/period-summary.ts).",
    ).toEqual([]);
  });

  it("lists only exemptions that still fold", () => {
    const found = folding();
    for (const p of EXEMPT) expect(found).toContain(p);
  });
});
