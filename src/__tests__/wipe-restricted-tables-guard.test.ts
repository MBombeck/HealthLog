/**
 * Structural guard: a wipe only deletes through what the app's own database
 * role is allowed to do.
 *
 * `scripts/db-app-role.mjs` takes DELETE away from the app on some tables.
 * The "delete all data" actions walk a list of models, so a table added to
 * the script's lists breaks both of them without a line of the wipe changing:
 * the statement is refused, the transaction rolls back, and the person gets a
 * 500. That is how `audit_logs` broke them in 1.50.0. Every wiped model whose
 * table is on one of those lists therefore needs an eraser of its own.
 *
 * Mutation check: remove `AuditLog` from `WIPE_ERASERS` and this goes red.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseWipeSchema } from "@/__tests__/helpers/wipe-schema-shape";
import { WIPE_ERASERS } from "@/lib/data-wipe/wipe-delegates";
import { WIPE_MODELS, wipeDelegateKey } from "@/lib/data-wipe/wipe-plan";
import {
  APPEND_ONLY_TABLES,
  READ_ONLY_TABLES,
} from "../../scripts/db-app-role.mjs";
import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";
import { modelTableMap } from "../../tests/integration/wipe-seeder";

const restricted = new Set<string>([
  ...APPEND_ONLY_TABLES,
  ...READ_ONLY_TABLES,
]);
const tables = modelTableMap();
const restrictedModels = [...parseWipeSchema().keys()].filter((model) =>
  restricted.has(tables.get(model) ?? ""),
);

describe("deletes on tables the app's role may not delete from", () => {
  it("sees the restricted tables the script declares", () => {
    expect(restrictedModels).toEqual(["AuditLog"]);
  });

  it("gives every wiped restricted model its own eraser, and no other", () => {
    expect(Object.keys(WIPE_ERASERS).sort()).toEqual(
      restrictedModels.filter((model) => WIPE_MODELS.includes(model)).sort(),
    );
  });

  it("finds no plain delete on one of them in the app", () => {
    const src = join(process.cwd(), "src");
    const plain = restrictedModels.map(
      (model) =>
        new RegExp(
          `\\b${wipeDelegateKey(model)}\\s*\\.\\s*(?:delete|deleteMany)\\s*\\(`,
        ),
    );
    const hits = walkSourceFiles(src, { floor: 3000 }).filter((file) => {
      if (/__tests__|\.test\.|^generated\//.test(file)) return false;
      const code = stripComments(readSourceText(join(src, file)));
      return plain.some((pattern) => pattern.test(code));
    });
    expect(hits).toEqual([]);
  });
});
