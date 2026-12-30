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

import { readSource, scanSourceMatches } from "./helpers/source-files";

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
  {
    file: "src/lib/imaging/schemas.ts",
    schema: "imagingExamCreateSchema",
    fields: ["performedAt"],
  },
  {
    file: "src/lib/imaging/schemas.ts",
    schema: "imagingExamUpdateSchema",
    fields: ["performedAt"],
  },
];

/**
 * Names that say "a day" but hold an instant on purpose. Every other value
 * named like a day (`…Day`, `…Date`, `…On`, `…Birth`) and built from an
 * instant validator fails the sweep below, listed above or not: the list is
 * written by hand, and an exam day once went through `isoDateTime()` under
 * the name `examDay` without anyone adding it.
 */
const INSTANT_BY_DESIGN: Array<{ file: string; name: string; why: string }> = [
  {
    file: "app/api/measurements/batch/route.ts",
    name: "startDate",
    why: "a HealthKit sample's start instant",
  },
  {
    file: "app/api/measurements/batch/route.ts",
    name: "endDate",
    why: "a HealthKit sample's end instant",
  },
  {
    file: "lib/validations/coach-plan.ts",
    name: "reviewDate",
    why: "a check-in instant on a timestamp column",
  },
  {
    file: "lib/validations/health-record-export.ts",
    name: "startDate",
    why: "an export range bound, an instant",
  },
  {
    file: "lib/validations/health-record-export.ts",
    name: "endDate",
    why: "an export range bound, an instant",
  },
  {
    file: "lib/validations/measurement-reminders.ts",
    name: "anchorDate",
    why: "a response DTO field, not an input",
  },
  {
    file: "lib/validations/measurement-reminders.ts",
    name: "endsOn",
    why: "a response DTO field, not an input",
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

describe("date-only input sweep", () => {
  // Response documentation under `lib/openapi` describes what is served; the
  // inputs it documents are the schemas checked here.
  const hits = scanSourceMatches(
    "src",
    /\b(\w*(?:Day|Date|On|Birth))\s*[:=]\s*(?:z\.)?(?:isoDateTime|validateEntryInstant|isPlausibleEntryInstant)\(/g,
    {
      fileFloor: 3000,
      matchFloor: INSTANT_BY_DESIGN.length,
      stripComments: true,
      include: (rel) =>
        !rel.includes("__tests__") &&
        !rel.startsWith("generated/") &&
        !rel.startsWith("lib/openapi/"),
    },
  ).map((m) => ({
    file: m.file,
    name: /^\w+/.exec(m.text)![0],
    line: m.line,
  }));

  it("finds no day-named value built from an instant validator", () => {
    const allowed = new Set(
      INSTANT_BY_DESIGN.map((entry) => `${entry.file}:${entry.name}`),
    );
    const unlisted = hits
      .filter((hit) => !allowed.has(`${hit.file}:${hit.name}`))
      .map((hit) => `${hit.file}:${hit.line} ${hit.name}`);
    expect(unlisted).toEqual([]);
  });

  it("lists no instant-by-design entry that no longer exists", () => {
    const found = new Set(hits.map((hit) => `${hit.file}:${hit.name}`));
    const stale = INSTANT_BY_DESIGN.filter(
      (entry) => !found.has(`${entry.file}:${entry.name}`),
    ).map((entry) => `${entry.file}:${entry.name}`);
    expect(stale).toEqual([]);
  });
});

describe("date-only input zone", () => {
  // "Not after today" is judged in the zone the server uses for the account:
  // the stored zone when it is usable, else the instance default. A bare
  // `user.timezone ?? DEFAULT_TIMEZONE` skips the instance default, so an
  // account without a stored zone on a server east of Berlin got 422 for
  // today until midnight in Berlin, while the client offered that day.
  const RAW = String.raw`[\w.]*timezone\s*(?:\?\?|\|\|)`;
  const RESOLVED = String.raw`await resolveStoredTimezone\(`;
  const SCHEMA_ZONE = new RegExp(
    String.raw`\b\w+Schema\(\s*(?:${RESOLVED}|${RAW})`,
    "g",
  );
  const calls = scanSourceMatches("src/app", SCHEMA_ZONE, {
    fileFloor: 500,
    matchFloor: 7,
    stripComments: true,
    include: (rel) => !rel.includes("__tests__"),
  });
  const isResolved = (text: string) => new RegExp(RESOLVED).test(text);

  it("builds no date-only schema from a raw stored zone", () => {
    const raw = calls.filter((m) => !isResolved(m.text));
    expect(raw.map((m) => `${m.file}:${m.line}`)).toEqual([]);
  });

  it("the routes that check a day resolve the zone the shared way", () => {
    expect(
      new Set(calls.filter((m) => isResolved(m.text)).map((m) => m.file)),
    ).toEqual(
      new Set([
        "api/allergies/route.ts",
        "api/allergies/[id]/route.ts",
        "api/imaging/route.ts",
        "api/imaging/[id]/route.ts",
        "api/labs/route.ts",
        "api/labs/[id]/route.ts",
        "api/labs/ocr/commit/route.ts",
      ]),
    );
  });

  it("the matcher sees both forms", () => {
    const one = (text: string) => [...text.matchAll(SCHEMA_ZONE)];
    const raw = one("allergyCreateSchema(user.timezone ?? DEFAULT_TIMEZONE)");
    expect(raw).toHaveLength(1);
    expect(isResolved(raw[0][0])).toBe(false);
    const resolved = one("x = labSchema(await resolveStoredTimezone(tz))");
    expect(resolved).toHaveLength(1);
    expect(isResolved(resolved[0][0])).toBe(true);
  });
});
