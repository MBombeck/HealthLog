/**
 * A create form posts through `useIdempotentPost()`, never through `apiPost`,
 * which mints a new key per call: a second tap on Save after a lost answer
 * then stored a second medication pack, family entry or check-up.
 *
 * The list names the create routes that replay an answer by its key and have
 * no unique column to stop a duplicate. A route joins it together with its
 * `withIdempotency` wrap.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSource,
  readSourceText,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** [the path as a client writes it, the route that answers it] */
const CREATES: Array<[path: RegExp, route: string]> = [
  [/"\/api\/family-history"/, "family-history"],
  [/\/inventory`/, "medications/[id]/inventory"],
  [/\/side-effects`/, "medications/[id]/side-effects"],
  [/"\/api\/medications\/categories"/, "medications/categories"],
  [/"\/api\/cycle\/symptoms\/custom"/, "cycle/symptoms/custom"],
  [/"\/api\/illness\/episodes"/, "illness/episodes"],
  [/"\/api\/anamnesis\/audit-c"/, "anamnesis/audit-c"],
];

describe("create forms keep one key until an answer arrives", () => {
  const clients = walkSourceFiles(SRC, { floor: 3000 })
    .filter((file) => /^(components|hooks|lib\/queries)\//.test(file))
    .filter((file) => !file.includes("__tests__"))
    .map((file) => ({ file, source: readSourceText(join(SRC, file)) }));

  it.each(CREATES)("%s", (path, route) => {
    const answers = readSource(
      `src/app/api/${route}/route.ts`,
      "withIdempotency",
    );
    expect(answers).toMatch(/withIdempotency[<(]/);
    const call = new RegExp(
      `\\b(\\w+)(?:<[^()]*>)?\\(\\s*(?:"[^"]*"|\`[^\`]*\`)`,
      "g",
    );
    const senders: string[] = [];
    for (const { file, source } of clients) {
      for (const match of source.matchAll(call)) {
        if (!path.test(match[0])) continue;
        if (match[1] === "post") senders.push(file);
        else expect(match[1], file).not.toBe("apiPost");
      }
    }
    expect(senders.length).toBeGreaterThan(0);
  });
});
