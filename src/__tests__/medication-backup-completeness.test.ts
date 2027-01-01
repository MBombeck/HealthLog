/**
 * Pair guard binding `prisma/schema.prisma`'s `Medication` model to the
 * medication backup and its restore (#1430).
 *
 * The class it closes: a medication column is added, the write routes and the
 * reads carry it, and the backup is "the follow-up". Nothing fails: the export
 * keeps building, the restore keeps parsing, and the column comes back NULL on
 * every restored medication. The saved leaflet link is the latest column; the
 * note (#1371) before it was carried only because its change remembered to.
 *
 * Both ends are literal code: the model block, the drug's own serialiser
 * (`serialiseMedicationRow`, every `m.<column>` it reads) and the restore's
 * row builder (`medicationRowData`, every key it writes). A column that is in
 * neither, and not in the exclusion lists below with its reason, fails here
 * by name.
 *
 * Mutation check: drop `leafletUrl: m.leafletUrl` from the serialiser, or
 * `leafletUrl:` from the restore, and the matching case goes red naming it;
 * add a scalar to the model and both go red until it is carried or excluded.
 */
import { describe, expect, it } from "vitest";

import { readSource } from "./helpers/source-files";

const SCHEMA = "prisma/schema.prisma";
const BACKUP_MODULE = "src/lib/export/medications-backup.ts";
const RESTORE_MODULE = "src/lib/export/medications-restore.ts";

/** Columns the file is right not to carry, each with the reason. */
const NOT_SERIALISED: Record<string, string> = {
  userId:
    "user-scoped backup; the owner is re-derived from the restoring account",
  endedAt:
    "the projection of the courses' own `endedAt`, which the file carries per course; the restore re-projects it (`projectCourseWindow`)",
};

/** Columns the row builder is right not to write, each with the reason. */
const NOT_RESTORED_BY_ROW: Record<string, string> = {
  id: "written beside the row data from the file's own id (disaster recovery) or minted fresh (portable)",
  endedAt:
    "re-projected from the restored courses by the course pass right after the row is created",
  createdAt:
    "written beside the row data by `restoredMedicationCreatedAt`, which falls back to the earliest dose for an older file",
  updatedAt:
    "written beside the row data from the file's own stamp when it carries one",
};

function modelBlock(schema: string, model: string): string {
  const start = schema.indexOf(`model ${model} {`);
  expect(start, `model ${model} not found`).toBeGreaterThan(-1);
  const end = schema.indexOf("\n}", start);
  expect(end).toBeGreaterThan(start);
  return schema.slice(start, end);
}

function declaredModels(schema: string): Set<string> {
  return new Set(
    [...schema.matchAll(/^model\s+([A-Za-z_]\w*)\s*\{/gm)].map((m) => m[1]),
  );
}

/** Column-backed fields of a model block: everything but relations. */
function scalarFields(block: string, models: Set<string>): string[] {
  const fields: string[] = [];
  for (const rawLine of block.split("\n").slice(1)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith("@@")) continue;
    const m = /^([a-zA-Z_]\w*)\s+([A-Za-z_]\w*)(\[\])?(\?)?/.exec(line);
    if (!m) continue;
    const [, name, type] = m;
    if (models.has(type) || line.includes("@relation")) continue;
    fields.push(name);
  }
  return fields;
}

function functionBody(source: string, declaration: string): string {
  const start = source.indexOf(declaration);
  expect(start, `${declaration} not found`).toBeGreaterThan(-1);
  const end = source.indexOf("\n}\n", start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("medication backup completeness", () => {
  const schema = readSource(SCHEMA, ["model Medication {"]);
  const columns = scalarFields(
    modelBlock(schema, "Medication"),
    declaredModels(schema),
  );
  const serialiser = functionBody(
    readSource(BACKUP_MODULE, ["function serialiseMedicationRow("]),
    "function serialiseMedicationRow(",
  );
  const rowBuilder = functionBody(
    readSource(RESTORE_MODULE, ["function medicationRowData("]),
    "function medicationRowData(",
  );
  const serialised = new Set(
    [...serialiser.matchAll(/\bm\.([a-zA-Z_$][\w$]*)/g)].map((m) => m[1]),
  );
  const restored = new Set(
    [...rowBuilder.matchAll(/^ {4}([a-zA-Z_$][\w$]*):/gm)].map((m) => m[1]),
  );

  it("parses all three ends into a plausible shape", () => {
    expect(columns.length).toBeGreaterThan(25);
    expect(columns).toContain("leafletUrl");
    expect(columns).toContain("noteEncrypted");
    expect(columns).not.toContain("schedules");
    expect(serialised.size).toBeGreaterThan(25);
    expect(restored.size).toBeGreaterThan(25);
  });

  it("the backup carries every Medication column", () => {
    const missing = columns.filter(
      (c) => !serialised.has(c) && !(c in NOT_SERIALISED),
    );
    expect(
      missing,
      "Medication columns the backup never reads. Carry each in serialiseMedicationRow (and the backup schema and the restore), or add it to NOT_SERIALISED with the reason.",
    ).toEqual([]);
  });

  it("the restore writes every Medication column back", () => {
    const missing = columns.filter(
      (c) => !restored.has(c) && !(c in NOT_RESTORED_BY_ROW),
    );
    expect(
      missing,
      "Medication columns the restore never writes. Write each in medicationRowData, or add it to NOT_RESTORED_BY_ROW with the reason.",
    ).toEqual([]);
  });

  it("the exclusion lists carry no stale entry", () => {
    for (const [column, reason] of [
      ...Object.entries(NOT_SERIALISED),
      ...Object.entries(NOT_RESTORED_BY_ROW),
    ]) {
      expect(columns, `${column} is no longer a Medication column`).toContain(
        column,
      );
      expect(reason.length).toBeGreaterThan(20);
    }
    for (const column of Object.keys(NOT_SERIALISED)) {
      expect(
        serialised.has(column),
        `${column} is excluded but serialised`,
      ).toBe(false);
    }
  });
});

/**
 * The same pair for a medication's packs (`MedicationInventoryItem`): the
 * serialiser's `inventoryItems` map (every `i.<column>` it reads) and the
 * restore's `inventoryItems: { create }` builder (every key it writes). The
 * carton labelling (`manufacturer`, `doseStrength`) is what a pack row shows
 * besides its counts, and it is exactly the kind of column a later change
 * adds to the form and the row and forgets here.
 *
 * Mutation check: drop `manufacturer: i.manufacturer` from the serialiser or
 * `manufacturer:` from the restore and the matching case names it.
 */
const ITEM_NOT_SERIALISED: Record<string, string> = {
  userId:
    "user-scoped backup; the owner is re-derived from the restoring account",
  medicationId:
    "the pack rides nested under its medication, which is its parent in the file",
};

const ITEM_NOT_RESTORED: Record<string, string> = {
  medicationId:
    "written by the nested create under the restored medication, not by the row",
};

function sliceFrom(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from, `${start} not found`).toBeGreaterThan(-1);
  const to = source.indexOf(end, from);
  expect(to, `${end} after ${start} not found`).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe("medication pack backup completeness", () => {
  const schema = readSource(SCHEMA, ["model MedicationInventoryItem {"]);
  const columns = scalarFields(
    modelBlock(schema, "MedicationInventoryItem"),
    declaredModels(schema),
  );
  const serialiser = sliceFrom(
    readSource(BACKUP_MODULE, ["inventoryItems: m.inventoryItems.map("]),
    "inventoryItems: m.inventoryItems.map(",
    "\n    })),",
  );
  const rowBuilder = sliceFrom(
    readSource(RESTORE_MODULE, ["inventoryItems: {"]),
    "inventoryItems: {",
    "\n    },",
  );
  const serialised = new Set(
    [...serialiser.matchAll(/\bi\.([a-zA-Z_$][\w$]*)/g)].map((m) => m[1]),
  );
  const restored = new Set(
    [
      ...rowBuilder.matchAll(/^ {8}([a-zA-Z_$][\w$]*):/gm),
      ...rowBuilder.matchAll(/\{ ([a-zA-Z_$][\w$]*): /g),
    ].map((m) => m[1]),
  );

  it("parses all three ends into a plausible shape", () => {
    expect(columns).toContain("manufacturer");
    expect(columns).toContain("notesEncrypted");
    expect(serialised).toContain("manufacturer");
    expect(restored).toContain("manufacturer");
    expect(restored).toContain("id");
  });

  it("the backup carries every pack column", () => {
    const missing = columns.filter(
      (c) => !serialised.has(c) && !(c in ITEM_NOT_SERIALISED),
    );
    expect(
      missing,
      "MedicationInventoryItem columns the backup never reads. Carry each in the inventoryItems map of serialiseMedicationRow (and the backup schema and the restore), or add it to ITEM_NOT_SERIALISED with the reason.",
    ).toEqual([]);
  });

  it("the restore writes every pack column back", () => {
    const missing = columns.filter(
      (c) => !restored.has(c) && !(c in ITEM_NOT_RESTORED),
    );
    expect(
      missing,
      "MedicationInventoryItem columns the restore never writes. Write each in the inventoryItems create of medicationRowData, or add it to ITEM_NOT_RESTORED with the reason.",
    ).toEqual([]);
  });

  it("the exclusion lists carry no stale entry", () => {
    for (const column of [
      ...Object.keys(ITEM_NOT_SERIALISED),
      ...Object.keys(ITEM_NOT_RESTORED),
    ]) {
      expect(columns, `${column} is no longer a pack column`).toContain(column);
    }
    for (const column of Object.keys(ITEM_NOT_SERIALISED)) {
      expect(
        serialised.has(column),
        `${column} is excluded but serialised`,
      ).toBe(false);
    }
  });
});

/**
 * The same pair for the plan (`MedicationSchedule`) and the recorded doses
 * (`MedicationIntakeEvent`). Which planned dose a row was for is stored in
 * columns nothing reads yet, so a backup that left them out would be noticed
 * only once it is too late to work them out again.
 */
const OWNED = "the restoring account and the restored medication";
const HISTORY_MODELS = [
  {
    model: "MedicationSchedule",
    variable: "s",
    serialiser: ["schedules: m.schedules.map(", "\n    })),"],
    builder: ["    schedules: {\n      create:", "\n      })),"],
    notSerialised: { medicationId: OWNED },
    notRestored: { medicationId: OWNED },
    helpers: {},
  },
  {
    model: "MedicationIntakeEvent",
    variable: "e",
    serialiser: ["function serialiseIntakeEvent(", "\n}\n"],
    builder: ["const isMerged = merged.has(e);", "\n      };"],
    notSerialised: { userId: OWNED },
    notRestored: {},
    /** Columns written through a helper, by the call that writes them. */
    helpers: {
      "...restoredPlanFact(": [
        "planLineId",
        "plannedAt",
        "plannedZone",
        "outsidePlan",
      ],
    },
  },
] as const;

describe.each(HISTORY_MODELS)("$model backup completeness", (spec) => {
  const schema = readSource(SCHEMA, [`model ${spec.model} {`]);
  const columns = scalarFields(
    modelBlock(schema, spec.model),
    declaredModels(schema),
  );
  const serialiser = sliceFrom(
    readSource(BACKUP_MODULE, [spec.serialiser[0]]),
    spec.serialiser[0],
    spec.serialiser[1],
  );
  const builder = sliceFrom(
    readSource(RESTORE_MODULE, [spec.builder[0]]),
    spec.builder[0],
    spec.builder[1],
  );
  const serialised = new Set(
    [
      ...serialiser.matchAll(
        new RegExp(`\\b${spec.variable}\\.([a-zA-Z_$][\\w$]*)`, "g"),
      ),
    ].map((m) => m[1]),
  );
  const restored = new Set([
    ...[
      ...builder.matchAll(/^ {8}([a-zA-Z_$][\w$]*)[:,]/gm),
      ...builder.matchAll(/\{ ([a-zA-Z_$][\w$]*): /g),
    ].map((m) => m[1]),
    ...Object.entries(spec.helpers).flatMap(([call, written]) =>
      builder.includes(call) ? written : [],
    ),
  ]);

  it("carries every column", () => {
    expect(columns.length).toBeGreaterThan(15);
    expect(
      columns.filter((c) => !serialised.has(c) && !(c in spec.notSerialised)),
      "Columns the backup never reads. Carry each, or add it to notSerialised with the reason.",
    ).toEqual([]);
  });

  it("writes every column back", () => {
    expect(
      columns.filter((c) => !restored.has(c) && !(c in spec.notRestored)),
      "Columns the restore never writes. Write each, or add it to notRestored with the reason.",
    ).toEqual([]);
  });

  it("the exclusion lists carry no stale entry", () => {
    for (const column of Object.keys(spec.notSerialised)) {
      expect(columns).toContain(column);
      expect(serialised.has(column), column).toBe(false);
    }
    for (const column of Object.keys(spec.notRestored)) {
      expect(columns).toContain(column);
      expect(restored.has(column), column).toBe(false);
    }
  });
});
