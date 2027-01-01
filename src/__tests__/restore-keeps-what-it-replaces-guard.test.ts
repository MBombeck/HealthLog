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
 *
 * "A copy" is not one thing. The server's own copies hold every model, and a
 * guard that asked only those was green while a person's own export, which
 * leaves the questionnaires and the consents out, emptied both tables. So
 * every table a restore empties names the part of the file that refills it
 * (`backup-section-models.ts`), and a file without that part, the personal
 * one or an older one, leaves the table alone.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  NOT_IN_BACKUP_MODELS,
  TWO_ENDED_MODELS,
} from "@/lib/export/backup-plan";
import {
  ALWAYS_NESTED,
  KEYS_WITHOUT_ROWS,
  NESTED_SECTIONS,
  SECTION_MODELS,
  SECTION_TABLES,
  type SectionKey,
  type SectionModel,
} from "@/lib/export/backup-section-models";
import {
  omittedParts,
  sparedModels,
  sparing,
} from "@/lib/export/restore-omitted";
import { backupPayloadSchema } from "@/lib/validations/backup";
import {
  KEPT_THROUGH_RESTORE,
  LET_GO_BY_RESTORE,
} from "@/lib/export/restore-set-aside";

import { readDeclaredSchema } from "./helpers/prisma-schema-names";
import {
  readSource,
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

describe("what a file does not hold", () => {
  const sections = Object.keys(SECTION_MODELS) as SectionKey[];
  const rooted = new Map<SectionModel, SectionKey>(
    sections.flatMap((key) =>
      SECTION_MODELS[key].map((model) => [model, key] as const),
    ),
  );
  /** What the personal file says about itself, and nothing else in it. */
  const PERSONAL = {
    ...Object.fromEntries(sections.map((key) => [key, []])),
    accountSettings: {},
    manifest: {
      documents: { included: "metadata-only" },
      workouts: { included: "summary-only" },
      mentalHealth: { included: "omitted" },
      consent: { included: "omitted" },
    },
  };

  it("has a part of the file behind every table a restore empties", () => {
    const { removed } = modelsDeletedByName();
    expect([...removed].filter((m) => !rooted.has(m as SectionModel))).toEqual(
      [],
    );
    expect(
      TWO_ENDED_MODELS.filter(
        (m) =>
          !rooted.has(m as SectionModel) &&
          !["CycleSymptom", "MoodTag", "MoodTagCategory"].includes(m),
      ),
    ).toEqual([]);
  });

  it("knows every key of the payload, as rows or as none", () => {
    expect(Object.keys(backupPayloadSchema.shape).sort()).toEqual(
      [...sections, ...Object.keys(KEYS_WITHOUT_ROWS)].sort(),
    );
  });

  it("names the table the schema gives each model", () => {
    const declared = new Map(
      readDeclaredSchema().models.map((m) => [m.name, m.physicalName]),
    );
    for (const [model, table] of Object.entries(SECTION_TABLES)) {
      expect(declared.get(model), model).toBe(table);
    }
  });

  it("says of every table written inside another part's entries whether files lack it", () => {
    const nested = new Set<string>([
      ...NESTED_SECTIONS.map(({ model }) => model),
      ...Object.keys(ALWAYS_NESTED),
    ]);
    const inside = sections.flatMap((key) => SECTION_MODELS[key].slice(1));
    expect(inside.filter((model) => !nested.has(model))).toEqual([]);
    for (const { section, model } of NESTED_SECTIONS) {
      expect(SECTION_MODELS[section] as readonly string[]).toContain(model);
    }
  });

  it("leaves the tables alone the personal file declares as left out", () => {
    expect([...sparedModels(omittedParts(PERSONAL))].sort()).toEqual(
      [
        "ConsentReceipt",
        "DocumentConditionLink",
        "DocumentContentIndex",
        "DocumentImportKey",
        "EncounterDocumentLink",
        "ExtractedFact",
        "ImagingExamDocumentLink",
        "InboundDocument",
        "LabResultDocumentLink",
        "MedicationDocumentLink",
        "MentalHealthAssessment",
        "VaccinationDocumentLink",
      ].sort(),
    );
  });

  it("empties every table for the server's own copy", () => {
    const own = {
      ...PERSONAL,
      manifest: {
        documents: { included: "encrypted-content" },
        mentalHealth: { included: "full" },
        consent: { included: "full" },
      },
    };
    expect(omittedParts(own)).toEqual([]);
  });

  it("passes over the delete of a table it leaves alone, and no other", async () => {
    const deleted: string[] = [];
    const table = (name: string) => ({
      deleteMany: async () => {
        deleted.push(name);
        return { count: 1 };
      },
    });
    const tx = {
      consentReceipt: table("consentReceipt"),
      lifeEvent: table("lifeEvent"),
    };
    const spared = sparing(
      tx as unknown as Parameters<typeof sparing>[0],
      new Set(["ConsentReceipt"] as const),
    );
    expect(await spared.consentReceipt.deleteMany({})).toEqual({ count: 0 });
    expect(await spared.lifeEvent.deleteMany({})).toEqual({ count: 1 });
    expect(deleted).toEqual(["lifeEvent"]);
  });

  it("hands every step of the restore that transaction", () => {
    readSource("src/lib/export/restore-backup.ts", "tx: sparing(tx, spared)");
    // A step that deletes through a client of its own would not ask.
    for (const file of walkSourceFiles(SRC, { floor: 3000 })) {
      if (
        !/^lib\/(?:export|cycle)\/[^/]+(?:-backup|-restore|backup)\.ts$/.test(
          file,
        )
      ) {
        continue;
      }
      expect(
        source(file).match(/\bprisma\s*\.\s*\w+\s*\.\s*delete/g),
        file,
      ).toBeNull();
    }
  });
});
