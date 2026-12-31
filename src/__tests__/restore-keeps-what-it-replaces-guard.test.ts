/**
 * Two rules for whatever replaces or empties one account's record.
 *
 * It stores the present state first. The data wipe did, the restore did not,
 * and the runbook filled the gap with a step that overwrote the very copy the
 * operator was about to restore.
 *
 * And a restore removes only what a copy carries, or what is rebuilt from it.
 * It used to delete every notification channel, which no copy holds, so
 * reminders stopped until somebody set each channel up again.
 *
 * The database removes more than the code names: whatever hangs off a deleted
 * row goes with it. Workout routes and sample series went that way on every
 * restore, and so did the documents of a share link. So the tables the
 * deletes reach are derived from the schema, and each one no copy holds is
 * either kept through the restore or let go with a written reason.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  NOT_IN_BACKUP_MODELS,
  TWO_ENDED_MODELS,
} from "@/lib/export/backup-plan";
import {
  KEPT_THROUGH_RESTORE,
  LET_GO_BY_RESTORE,
} from "@/lib/export/restore-set-aside";

import { readDeclaredSchema } from "./helpers/prisma-schema-names";
import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const source = (file: string) => stripComments(readSourceText(join(SRC, file)));

/** A loop over the models or steps that empty an account. */
const EMPTIES =
  /\bof\s+(?:RESTORE_CLEAR_STEPS|WIPE_MODELS|ADMIN_WIPE_MODELS)\b/;

/**
 * Every file that empties an account: the copy it takes, how it stops when
 * that copy could not be written, and what follows.
 */
const TAKES_COPY: Record<
  string,
  { copy: string; stops: string; then: string }
> = {
  "app/api/settings/data/route.ts": {
    copy: "await takePreWipeCopy(",
    stops: '{ errorCode: "data_wipe.copy_failed" }',
    then: "prisma.$transaction(",
  },
  "lib/export/restore-backup.ts": {
    copy: "await keepPresentState(",
    stops: "if (!present.ok) return present.outcome;",
    then: "await replaceAccount(",
  },
};

/** Empties accounts without a copy, and why. */
const TAKES_NONE: Record<string, string> = {
  "app/api/admin/data/route.ts":
    "the operator clearing every account of the host; nothing is meant to stay",
};

/** Not in any copy, and still removed by a restore, and why. */
const REMOVED_THOUGH_NOT_CARRIED: Record<string, string> = {
  MeasurementFoldRepair:
    "says this database's readings were repaired, which the restored ones were not",
};

describe("what empties an account", () => {
  const files = walkSourceFiles(SRC, { floor: 3000 }).filter(
    (file) =>
      !/__tests__|\.test\.|^generated\//.test(file) &&
      EMPTIES.test(source(file)),
  );

  it("is a known place", () => {
    expect(files.sort()).toEqual(
      [...Object.keys(TAKES_COPY), ...Object.keys(TAKES_NONE)].sort(),
    );
  });

  it.each(Object.entries(TAKES_COPY))(
    "keeps the present state first in %s, or stops",
    (file, { copy, stops, then }) => {
      const text = source(file);
      const at = [copy, stops, then].map((part) => text.lastIndexOf(part));
      expect(at[0]).toBeGreaterThan(-1);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    },
  );
});

/** Every model a restore deletes from by name, and how many calls do. */
function modelsDeletedByName() {
  const models = new Map(
    readDeclaredSchema().models.map(({ name }) => [
      name[0]!.toLowerCase() + name.slice(1),
      name,
    ]),
  );
  const removed = new Set<string>();
  let deletes = 0;
  for (const file of walkSourceFiles(SRC, { floor: 3000 })) {
    if (!/^lib\/(?:export|cycle)\/[^/]+\.ts$/.test(file)) continue;
    // The pieces of a stored copy, not the account's record.
    if (file === "lib/export/store-backup-blob.ts") continue;
    for (const [, delegate] of source(file).matchAll(
      /\btx\s*\.\s*(\w+)\s*\.\s*delete(?:Many)?\s*\(/g,
    )) {
      deletes += 1;
      const model = models.get(delegate!);
      if (model) removed.add(model);
    }
  }
  return { removed, deletes };
}

/** Prisma's default for a reference that declares no `onDelete`. */
const onDeleteOf = (r: { onDelete: string | null; optional: boolean }) =>
  r.onDelete ?? (r.optional ? "SetNull" : "Restrict");

describe("what a restore removes", () => {
  it("is carried by the copy or rebuilt from it", () => {
    const { removed, deletes } = modelsDeletedByName();
    expect(deletes).toBeGreaterThan(40);
    expect([...removed].filter((m) => m in NOT_IN_BACKUP_MODELS)).toEqual(
      Object.keys(REMOVED_THOUGH_NOT_CARRIED),
    );
  });

  it("takes nothing along unsaid: every reference outside the copy is kept or let go", () => {
    const { models } = readDeclaredSchema();
    const { removed: gone } = modelsDeletedByName();
    for (let before = -1; before !== gone.size;) {
      before = gone.size;
      for (const model of models) {
        if (
          model.relations.some(
            (r) => gone.has(r.target) && onDeleteOf(r) === "Cascade",
          )
        ) {
          gone.add(model.name);
        }
      }
    }
    expect(gone.size).toBeGreaterThan(100);

    const carried = new Set<string>(TWO_ENDED_MODELS);
    const reached = models
      .filter((model) => !carried.has(model.name))
      .flatMap((model) =>
        model.relations
          .filter((r) => gone.has(r.target))
          .map((r) => `${model.name}.${r.fields.join("+")}`),
      );
    // A new one: keep it (`KEPT_THROUGH_RESTORE`), or say in
    // `LET_GO_BY_RESTORE` why losing it on every restore is right.
    expect(reached.sort()).toEqual(
      [
        ...Object.keys(KEPT_THROUGH_RESTORE),
        ...Object.keys(LET_GO_BY_RESTORE),
      ].sort(),
    );
  });

  it("names the table and column the schema gives each kept row", () => {
    const { models } = readDeclaredSchema();
    for (const [name, rows] of Object.entries(KEPT_THROUGH_RESTORE)) {
      const [modelName, fieldName] = name.split(".");
      const model = models.find((m) => m.name === modelName);
      expect(model?.physicalName).toBe(rows.table);
      expect(
        model?.fields.find((f) => f.name === fieldName)?.physicalName,
      ).toBe(rows.link);
      const relation = model?.relations.find((r) =>
        r.fields.includes(fieldName!),
      );
      expect(onDeleteOf(relation!) === "SetNull").toBe(
        rows.relinkOnly === true,
      );
    }
  });
});
