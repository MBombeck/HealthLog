/**
 * Every way a dose is written asks first whether the request was answered
 * before (`findKeyedIntake`, or `replacedKeys` for a whole file).
 *
 * The key on the row is not enough: a correction takes it off. The Telegram
 * webhook looked at the row alone, and a message delivered again after the
 * dose was corrected recorded it a second time.
 *
 * Read per function, with the TypeScript parser. A function that inserts a
 * dose or calls one of the shared writers has to ask itself, or every function
 * that uses it has to, up to the route or the job. A function nobody asks for
 * is a finding: the second of two writers in one file as well as a new caller
 * of `updateIntakeStatus`.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

/** The shared writers; what they do is up to their callers. */
const SHARED_WRITERS = ["applyCanonicalSlotWrite", "createAdHocIntake"];
const INSERT =
  /\bmedicationIntakeEvent\s*\.(?:create|createMany|createManyAndReturn|upsert)\(/;
const LOOKUPS = ["findKeyedIntake", "replacedKeys"];

/** Functions that only look the key up for their caller. */
const ASKS_FOR_CALLER = [
  "app/api/ingest/medication/route.ts#replayAnswer",
  "lib/medications/intake-bulk/entry.ts#answerKnownKey",
  "lib/medications/intake-bulk/entry.ts#screenEntry",
  "lib/medications/intake-import-converge.ts#claimChunk",
  "lib/medications/record-intake/record-intake.ts#answerKnownKey",
  "lib/medications/update-intake-status/update-intake-status.ts#findRepeatedStatusUpdate",
];

const ANSWERS_NO_REQUEST: Record<string, string> = {
  "lib/medications/scheduling/slot-upsert.ts#writeCanonicalSlot":
    "the shared slot writer",
  "lib/medications/ad-hoc-intake.ts#insertWithStock": "the shared insert",
  "lib/medications/update-intake-event.ts#moveIntakeToSlot":
    "an edit of a row by its id; its answer is kept with the request",
  "lib/medications/scheduling/project-today-intakes.ts#projectToday":
    "open placeholders",
  "lib/jobs/reminder/medication-reminder-check.ts#handleReminderCheck":
    "open placeholders",
  "lib/jobs/intake-auto-take.ts#applyDecision": "the server's own take",
  "lib/export/medications-restore.ts#restoreIntakeEvents":
    "rows of a backup, keys included",
  "lib/medications/backfill-doses.ts#recordBackfill":
    "fills the slots that are open now; a dose in it has no key",
};

interface Fn {
  id: string;
  file: string;
  name: string;
  exported: boolean;
  text: string;
  /** Every name the function uses, its own aside. */
  uses: Set<string>;
}

function functionsOf(file: string, text: string): Fn[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Fn[] = [];
  const add = (name: string, node: ts.Node, statement: ts.Statement) => {
    const uses = new Set<string>();
    const visit = (child: ts.Node): void => {
      // `row.name` and `{ name: … }` name a field, not the function.
      const field =
        ts.isIdentifier(child) &&
        ((ts.isPropertyAccessExpression(child.parent) &&
          child.parent.name === child) ||
          (ts.isPropertyAssignment(child.parent) &&
            child.parent.name === child));
      if (ts.isIdentifier(child) && !field) uses.add(child.text);
      ts.forEachChild(child, visit);
    };
    ts.forEachChild(node, visit);
    uses.delete(name);
    const exported =
      ts.canHaveModifiers(statement) &&
      (ts.getModifiers(statement) ?? []).some(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword,
      );
    const id = `${file}#${name}`;
    found.push({ id, file, name, exported, text: node.getText(sf), uses });
  };
  for (const statement of sf.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declared of statement.declarationList.declarations) {
        add(declared.name.getText(sf), declared, statement);
      }
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      add(statement.name.text, statement, statement);
    } else if (
      !ts.isImportDeclaration(statement) &&
      !ts.isInterfaceDeclaration(statement) &&
      !ts.isTypeAliasDeclaration(statement)
    ) {
      add("(module)", statement, statement);
    }
  }
  return found;
}

const sources = walkSourceFiles("src", { floor: 3000 })
  .filter(
    (file) => !/^generated\/|(?:^|\/)__tests__\/|\.test\.tsx?$/.test(file),
  )
  .map((file) => ({ file, text: readSourceText(`src/${file}`) }));

const parsed = new Map<string, Fn[]>();
function functionsNaming(name: string): Fn[] {
  const word = new RegExp(`\\b${name}\\b`);
  return sources
    .filter(({ text }) => word.test(text))
    .flatMap(({ file, text }) => {
      if (!parsed.has(file)) parsed.set(file, functionsOf(file, text));
      return parsed.get(file)!;
    });
}

const helpers = ASKS_FOR_CALLER.map((id) => {
  const name = id.slice(id.indexOf("#") + 1);
  return { id, name, fn: functionsNaming(name).find((fn) => fn.id === id) };
});

const looksUp = (user: Fn) =>
  LOOKUPS.some((name) => user.uses.has(name)) ||
  helpers.some(
    ({ id, name, fn }) =>
      id !== user.id &&
      user.uses.has(name) &&
      (fn?.file === user.file || fn?.exported === true),
  );

const declares = (file: string, name: string) =>
  parsed.get(file)?.some((fn) => fn.name === name) === true;

const usersOf = (fn: Fn) =>
  functionsNaming(fn.name).filter(
    (user) =>
      user.uses.has(fn.name) &&
      // Elsewhere only the exported one, unless the file has its own.
      (user.file === fn.file || (fn.exported && !declares(user.file, fn.name))),
  );

/** Follows the writers up to who asks, and to who does not. */
function trace() {
  const asking = new Set<string>();
  const exempt = new Set<string>();
  const unasked = new Set<string>();
  const seen = new Set<string>();
  const queue = [
    ...functionsNaming("medicationIntakeEvent").filter((fn) =>
      INSERT.test(fn.text),
    ),
    ...SHARED_WRITERS.flatMap((name) =>
      functionsNaming(name).filter((fn) => fn.uses.has(name)),
    ),
  ];
  for (let fn = queue.pop(); fn; fn = queue.pop()) {
    if (seen.has(fn.id)) continue;
    seen.add(fn.id);
    if (fn.id in ANSWERS_NO_REQUEST) exempt.add(fn.id);
    else if (looksUp(fn)) asking.add(fn.id);
    else {
      const users = usersOf(fn);
      if (users.length === 0) unasked.add(fn.id);
      queue.push(...users);
    }
  }
  return { asking, exempt, unasked };
}

const { asking, exempt, unasked } = trace();

describe("a dose request is recognised by its key on every way", () => {
  it("leaves no writer that nobody asks for", () => {
    expect([...unasked].toSorted()).toEqual([]);
  });

  it("finds every way a request arrives", () => {
    expect([...asking].toSorted()).toEqual([
      "app/api/ingest/medication/route.ts#POST",
      "app/api/medications/intake/route.ts#postStatus",
      "lib/jobs/medication-intake-import.ts#processNextChunk",
      "lib/medications/intake-bulk/entry.ts#ingestEntry",
      "lib/medications/record-intake/record-intake.ts#recordIntake",
      "lib/telegram-dose-writes.ts#markMedicationSkipped",
      "lib/telegram-dose-writes.ts#markMedicationTaken",
    ]);
  });

  it("keeps no reason for a writer that is gone", () => {
    expect([...exempt].toSorted()).toEqual(
      Object.keys(ANSWERS_NO_REQUEST).toSorted(),
    );
  });

  it.each(helpers)("$id looks the key up", ({ fn }) => {
    expect(fn && looksUp(fn)).toBe(true);
  });
});
