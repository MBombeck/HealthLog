/**
 * A new kind of entry that is synced or can be deleted does not fall out of
 * what a person's own export leaves standing when it is restored into the
 * same account (`restore-same-account.ts`).
 *
 * Read from `prisma/schema.prisma`:
 *   - a `deletedAt` column makes a table's deleted rows marks; the restore
 *     finds those by the column, and this holds the column's name to it;
 *   - a model that is nothing but a memory of deletions or imports is named in
 *     {@link MARK_LEDGERS} or below, with the reason;
 *   - a model with an external id either has a deletion mark, or its reason
 *     here for needing none.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { SECTION_TABLES } from "@/lib/export/backup-section-models";
import { MARK_LEDGERS, markedTables } from "@/lib/export/restore-same-account";

import { SCHEMA_PATH } from "./helpers/prisma-schema-names";

const models = [
  ...readFileSync(SCHEMA_PATH, "utf8").matchAll(/^model (\w+) \{\n(.*?)^\}/gms),
].map(([, name, body]) => ({
  name: name!,
  body: body!.replace(/^\s*\/\/.*$/gm, ""),
}));
const inBackup = models.filter(({ name }) => name in SECTION_TABLES);
const tables = SECTION_TABLES as Readonly<Record<string, string>>;

const columnsOf = (table: string): ReadonlySet<string> => {
  const model = inBackup.find(({ name }) => tables[name] === table);
  return new Set(
    [...(model?.body.matchAll(/^\s+(\w+)\s+\w+.*$/gm) ?? [])].map(
      ([line, field]) => /@map\("([^"]+)"\)/.exec(line!)?.[1] ?? field!,
    ),
  );
};
const marked = new Set(
  markedTables(new Set(Object.values(tables)), columnsOf).map(
    ({ table }) => table,
  ),
);

/** Ledgers the restore keeps another way. */
const KEPT_ELSEWHERE: Record<string, string> = {
  DocumentImportKey: "goes with the documents, which the file leaves out",
};

/** Synced entries whose deletion leaves no mark anywhere in the product. */
const NO_MARK: Record<string, string> = {
  Workout: "deleted outright; the mark is WorkoutTombstone",
  Medication: "deleted outright; the phone asks before it mirrors one again",
  PersonalRecord: "worked out from the readings, nobody deletes one",
  EncounterQuestion: "its visit lists the questions deleted from it",
  EcgRecording: "deleted outright, by the phone that sent it",
};

describe("what a restore of a person's own export leaves standing", () => {
  it("reads the schema", () => {
    expect(inBackup.length).toBeGreaterThan(80);
    expect(marked.size).toBeGreaterThan(25);
  });

  it("keeps the deleted rows of every model that has any", () => {
    const missing = inBackup
      .filter(({ body }) => /^\s+\w*deleted\w*At\s/im.test(body))
      .filter(({ name }) => !marked.has(tables[name]!))
      .map(({ name }) => name);
    expect(missing).toEqual([]);
  });

  it("keeps every table that only remembers", () => {
    const missing = inBackup
      .filter(({ name }) =>
        /Tombstone|ImportKey|Imported|Exclusion|Ledger|Deleted/.test(name),
      )
      .filter(({ name }) => !marked.has(tables[name]!))
      .filter(({ name }) => !(name in KEPT_ELSEWHERE))
      .map(({ name }) => name);
    expect(missing).toEqual([]);
  });

  it("knows how each synced entry's deletion is remembered", () => {
    const missing = inBackup
      .filter(({ body }) => /^\s+external\w*Id\s/m.test(body))
      .filter(({ name }) => !marked.has(tables[name]!))
      .filter(({ name }) => !(name in NO_MARK))
      .map(({ name }) => name);
    expect(missing).toEqual([]);
  });

  it("names only what exists", () => {
    const names = inBackup.map(({ name }) => name);
    for (const name of [
      ...Object.keys(MARK_LEDGERS),
      ...Object.keys(KEPT_ELSEWHERE),
      ...Object.keys(NO_MARK),
    ]) {
      expect(names).toContain(name);
    }
  });
});
