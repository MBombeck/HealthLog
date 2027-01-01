/**
 * Every key an audit writer files is one somebody decided about.
 *
 * The admin's audit log withholds a key it does not know
 * (`src/lib/auth/audit-details-view.ts`), so a new writer cannot leak a
 * record's value. It can still hide a harmless count, or be waved onto the
 * shown list without a look. So each key of a literal `details` object handed
 * to `auditLog` (spreads, both arms of a condition and the `extra` of
 * `destroyedDetails` included) is either shown by the view or named here as
 * withheld. Details built elsewhere and passed by name are not read; at run
 * time the view judges them the same way.
 */
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { auditDetailKind } from "@/lib/auth/audit-details-view";

import {
  readSourceText,
  requireFloor,
  walkSourceFiles,
} from "./helpers/source-files";
import { parse } from "./helpers/source-metrics";

const SRC = join(process.cwd(), "src");

/**
 * Keys that name an instant. The view goes by the value there: an instant is
 * shown, anything else under the same key (a cycle goal in `to`) is not.
 */
const INSTANT_KEY =
  /^(?:date|day|from|to|until|printedExpiry)$|(?:At|Date|From|On|To|Until)$/;

/** Keys of rows about a record that the view withholds on purpose. */
const WITHHELD_KEYS: readonly string[] = [
  "after",
  "amountMl",
  "antigenSlug",
  "autoMarkTaken",
  "before",
  "boosterIntervalMonths",
  "builtIn",
  "cadence",
  "category",
  "charts",
  "components",
  "consentMinted",
  "containerType",
  "count",
  "counted",
  "days",
  "delta",
  "dismiss",
  // The times a person took a dose for.
  "dosesMovedByPlanChange",
  "doseUnit",
  "doseValue",
  "entry",
  "excluded",
  "factType",
  // Shown elsewhere. A cycle or questionnaire row withholds it: which field
  // changed already says something about the person (`FIELD_NAMES_WITHHELD`).
  "fields",
  "finalState",
  "foldedInto",
  "helpful",
  "icon",
  "idempotencyKey",
  "ilaeType",
  "instrument",
  "intakesUndone",
  "intakeWritten",
  "intensity",
  "interval",
  "intervalDays",
  "isActive",
  "keptForData",
  "key",
  "kind",
  "leaves",
  "linked",
  "measurementType",
  "medicationName",
  "metric",
  "metricSourceType",
  "modality",
  "mood",
  "name",
  "next",
  "nextState",
  "openscaleUser",
  "plannedSessions",
  "precision",
  "previousContentType",
  "previousSymptoms",
  "prevState",
  "range",
  "rating",
  "relationship",
  "replacedCadence",
  "rescueDoses",
  "restore",
  "resultingAmount",
  "rrule",
  "sections",
  "set",
  "severity",
  "severityBand",
  "sleepStage",
  "sportType",
  "status",
  "type",
  "types",
  "unit",
  "unitsRemaining",
  "unitsTotal",
  "version",
  "window",
];

interface Written {
  action: string;
  key: string;
  at: string;
}

function keysOf(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node)) return keysOf(node.expression);
  if (ts.isConditionalExpression(node)) {
    return [...keysOf(node.whenTrue), ...keysOf(node.whenFalse)];
  }
  if (ts.isBinaryExpression(node)) return keysOf(node.right);
  if (ts.isCallExpression(node)) {
    const callee = node.expression.getText();
    if (callee === "JSON.stringify" && node.arguments[0]) {
      return keysOf(node.arguments[0]);
    }
    const args = node.arguments[0];
    if (
      callee === "destroyedDetails" &&
      args &&
      ts.isObjectLiteralExpression(args)
    ) {
      const extra = property(args, "extra");
      return extra ? keysOf(extra) : [];
    }
    return [];
  }
  if (!ts.isObjectLiteralExpression(node)) return [];
  return node.properties.flatMap((p) =>
    ts.isSpreadAssignment(p)
      ? keysOf(p.expression)
      : p.name && !ts.isComputedPropertyName(p.name)
        ? [p.name.text]
        : [],
  );
}

function property(
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined {
  for (const p of object.properties) {
    if (ts.isPropertyAssignment(p) && p.name.getText() === name) {
      return p.initializer;
    }
  }
  return undefined;
}

function writtenIn(file: string): Written[] {
  const text = readSourceText(join(SRC, file));
  if (!text.includes("auditLog")) return [];
  const source = parse(file, text);
  const out: Written[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      const [first, second] = node.arguments;
      let action: ts.Expression | undefined;
      let details: ts.Expression | undefined;
      if (/(?:^|\.)auditLog$/.test(callee)) {
        action = first;
        if (second && ts.isObjectLiteralExpression(second)) {
          details = property(second, "details");
        }
      } else if (/\bauditLog\.create$/.test(callee) && first) {
        const data = ts.isObjectLiteralExpression(first)
          ? property(first, "data")
          : undefined;
        if (data && ts.isObjectLiteralExpression(data)) {
          action = property(data, "action");
          details = property(data, "details");
        }
      }
      if (action && details) {
        const name = ts.isStringLiteralLike(action) ? action.text : "";
        for (const key of keysOf(details)) {
          out.push({ action: name, key, at: `${file}: ${name || "?"} ${key}` });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe("the keys of an audit row", () => {
  const written = walkSourceFiles(SRC, { floor: 3000 })
    .filter((p) => !p.startsWith("generated/") && !p.includes("__tests__"))
    .flatMap(writtenIn)
    // Dropped from every row, whatever its action.
    .filter(({ key }) => !["previous", "username"].includes(key));
  // An action built at run time has no family to read here.
  const withheld = written.filter(
    ({ action, key }) =>
      action !== "" &&
      !INSTANT_KEY.test(key) &&
      auditDetailKind(action, key) === "withheld",
  );

  it("are read", () => {
    requireFloor("keys of audit details", written, 700);
  });

  it("are shown, or withheld on purpose", () => {
    expect(
      withheld
        .filter(({ key }) => !WITHHELD_KEYS.includes(key))
        .map(({ at }) => at),
    ).toEqual([]);
  });

  it("are still written when they are on the list", () => {
    const keys = new Set(withheld.map(({ key }) => key));
    expect(WITHHELD_KEYS.filter((key) => !keys.has(key))).toEqual([]);
  });
});
