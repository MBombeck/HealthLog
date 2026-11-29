/**
 * Every date-only field a client writes goes through the date-only input
 * helper (`src/lib/validations/date-only.ts`), never through the instant
 * validators.
 *
 * The class this closes: a date-only value checked as an instant. An allergy
 * onset of "today" sent as 12:00 UTC of that day lies in the future for
 * anyone east of UTC before noon UTC, so the instant bound refused it, and a
 * client that fell back to "now" stored the previous day. A date-only field
 * asks "is this day after today in the person's zone?", which only the helper
 * asks.
 *
 * The guard reads source. For each listed schema it takes the schema's body,
 * finds each listed field, and follows the field's value one step to a local
 * declaration (`doseDay(timeZone)`, `isoDate`). That text must call one of the
 * helper's builders and none of the instant validators. Every listed field
 * must be found, so a rename cannot leave the guard green by matching nothing.
 * A new date-only field is added here when it is written.
 */
import { describe, expect, it } from "vitest";

import { readSource } from "./helpers/source-files";

interface DateOnlyField {
  file: string;
  /** The `const` / `function` that holds the field. */
  schema: string;
  fields: string[];
}

export const DATE_ONLY_FIELDS: DateOnlyField[] = [
  {
    file: "src/lib/validations/allergy.ts",
    schema: "allergyCreateSchema",
    fields: ["onsetAt"],
  },
  {
    file: "src/lib/validations/allergy.ts",
    schema: "allergyUpdateSchema",
    fields: ["onsetAt"],
  },
  {
    file: "src/lib/validations/vaccinations.ts",
    schema: "vaccinationCreateSchema",
    fields: ["occurredAt"],
  },
  {
    file: "src/lib/validations/vaccinations.ts",
    schema: "vaccinationUpdateSchema",
    fields: ["occurredAt"],
  },
  {
    file: "src/lib/validations/auth.ts",
    schema: "profileSchema",
    fields: ["dateOfBirth"],
  },
  {
    file: "src/lib/validations/onboarding.ts",
    schema: "onboardingCompleteSchema",
    fields: ["dateOfBirth"],
  },
  {
    file: "src/lib/validations/managed-profiles.ts",
    schema: "managedProfileFields",
    fields: ["dateOfBirth"],
  },
  {
    file: "src/lib/validations/labs.ts",
    schema: "createLabResultSchema",
    fields: ["takenAt"],
  },
  {
    file: "src/lib/validations/labs.ts",
    schema: "updateLabResultSchema",
    fields: ["takenAt"],
  },
  {
    file: "src/lib/validations/labs-ocr.ts",
    schema: "ocrCommitRowSchema",
    fields: ["takenAt"],
  },
  {
    file: "src/lib/validations/inbound-documents.ts",
    schema: "conditionEditSchema",
    fields: ["onsetDate"],
  },
  {
    file: "src/lib/validations/inbound-documents.ts",
    schema: "observationEditSchema",
    fields: ["effectiveDate"],
  },
  {
    file: "src/lib/validations/inbound-documents.ts",
    schema: "medicationEditSchema",
    fields: ["effectiveDate"],
  },
  {
    file: "src/lib/validations/inbound-documents.ts",
    schema: "documentCreateSchema",
    fields: ["documentDate"],
  },
  {
    file: "src/lib/validations/inbound-documents.ts",
    schema: "documentUpdateSchema",
    fields: ["documentDate"],
  },
  {
    file: "src/lib/validations/medication/create-update.ts",
    schema: "courseWindowFields",
    fields: ["startsOn", "endsOn"],
  },
  {
    file: "src/lib/validations/medication/course.ts",
    schema: "createMedicationCourseSchema",
    fields: ["startsOn", "endsOn"],
  },
  {
    file: "src/lib/validations/medication/course.ts",
    schema: "updateMedicationCourseSchema",
    fields: ["startsOn", "endsOn"],
  },
  {
    file: "src/lib/validations/treatment-series.ts",
    schema: "treatmentSeriesCreateSchema",
    fields: ["startsOn", "validUntil"],
  },
  {
    file: "src/lib/validations/treatment-series.ts",
    schema: "treatmentSeriesUpdateSchema",
    fields: ["startsOn", "validUntil", "endedOn"],
  },
  {
    file: "src/lib/validations/illness.ts",
    schema: "illnessDayLogInputSchema",
    fields: ["date"],
  },
];

const HELPER_CALL =
  /\b(dateOnlyInput|dateOnlyInputShape|dateOnlyDayKey|dateOnlyOrInstant)\(/;
const INSTANT_VALIDATOR =
  /\b(validateEntryInstant|isPlausibleEntryInstant|isoDateTime)\(/;

/** Text from `start` up to the first `stop` character outside brackets. */
function scanExpression(source: string, start: number, stop: string): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === "\\") i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) {
      if (depth === 0) return source.slice(start, i);
      depth -= 1;
    } else if (depth === 0 && stop.includes(c)) return source.slice(start, i);
  }
  return source.slice(start);
}

/** The body of a top-level `const` or `function` declaration. */
function declarationBody(source: string, name: string): string | null {
  const match = new RegExp(
    `^(?:export )?(?:const|function) ${name}\\b[^\\n]*`,
    "m",
  ).exec(source);
  if (!match) return null;
  const next = source
    .slice(match.index + 1)
    .search(/^(?:export )?(?:const|function|type|interface) /m);
  return next === -1
    ? source.slice(match.index)
    : source.slice(match.index, match.index + 1 + next);
}

/** Each value expression `field:` has in `body`, followed one step. */
function fieldExpressions(
  source: string,
  body: string,
  field: string,
): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(new RegExp(`(?<![\\w.])${field}\\s*:`, "g"))) {
    const value = scanExpression(body, m.index + m[0].length, ",;").trim();
    const head = /^([A-Za-z_$][\w$]*)/.exec(value)?.[1];
    const local = head && head !== "z" ? declarationBody(source, head) : null;
    out.push(local ? `${value}\n${local}` : value);
  }
  return out;
}

describe("date-only input guard", () => {
  for (const entry of DATE_ONLY_FIELDS) {
    const source = readSource(entry.file, entry.schema);
    for (const field of entry.fields) {
      it(`${entry.schema}.${field} goes through the date-only helper`, () => {
        const body = declarationBody(source, entry.schema);
        expect(
          body,
          `${entry.schema} not found in ${entry.file}`,
        ).not.toBeNull();
        const expressions = fieldExpressions(source, body!, field);
        // A matcher that finds nothing proves nothing.
        expect(expressions.length).toBeGreaterThan(0);
        for (const expression of expressions) {
          expect(expression).toMatch(HELPER_CALL);
          expect(expression).not.toMatch(INSTANT_VALIDATOR);
        }
      });
    }
  }
});
