/**
 * What a file leaves out stays as it is in the account.
 *
 * The restore empties a table and writes the file's rows in their place. For
 * a part the file does not hold that is an erasure, and it was reported as a
 * success: a person's own export put back into the same account took the
 * questionnaires and the consents with it, and a copy from before an update
 * took whatever the update had added. An empty part is another matter. It
 * says that there was nothing, and nothing is what comes back.
 *
 * Left out is what the manifest declares as left out, and what has no key in
 * the file at all: that file was written before the part existed.
 *
 * Two things keep such rows. The restore's own deletes pass them over
 * ({@link sparing}). And where the rows hang off others that are replaced,
 * the database would take them or cut their link, so a copy of them waits in
 * a temporary table, inside the restore's transaction, and fills in what is
 * missing once the others are back.
 *
 * The deletion marks of an account that gets its own export back wait the
 * same way (`restore-same-account.ts`).
 */
import type { Prisma } from "@/generated/prisma/client";
import {
  NESTED_SECTIONS,
  SECTION_MODELS,
  SECTION_TABLES,
  type SectionKey,
  type SectionModel,
} from "@/lib/export/backup-section-models";
import {
  isOwnExportInPlace,
  markedTables,
} from "@/lib/export/restore-same-account";
import type { RestoreSkipLog } from "@/lib/export/restore-skips";
import {
  listForeignKeys,
  type ForeignKeyRow,
} from "@/lib/export/tenant-boundary";
import { ownValue } from "@/lib/own-key";

type Tx = Prisma.TransactionClient;
type Raw = Readonly<Record<string, unknown>>;

/** A part the file does not hold. */
interface OmittedPart {
  /** The payload key, or `section.key` for a part inside the entries. */
  key: string;
  /** The tables it speaks for; the first one is the one that is counted. */
  models: readonly SectionModel[];
  /** The rows hang off entries the file does hold, and go with their delete. */
  nested: boolean;
}

/** Which end of a document link the file never has without the documents. */
const DOCUMENT_LINKS: readonly SectionKey[] = [
  "documentConditionLinks",
  "extractedFacts",
  "documentImportKeys",
  "imagingExamDocumentLinks",
  "encounterDocumentLinks",
  "vaccinationDocumentLinks",
  "labResultDocumentLinks",
  "medicationDocumentLinks",
];

/** Where an older file says the same thing under another key. */
const SAID_ELSEWHERE: Readonly<Partial<Record<SectionKey, string>>> = {
  // The one home, in the account settings.
  environmentHomes: "accountSettings",
  environmentHomeDays: "accountSettings",
  // The one condition, in the series.
  treatmentSeriesConditionLinks: "treatmentSeries",
};

const isRecord = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isEmpty = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.length === 0);

/**
 * The parts a file does not hold, from the file as `JSON.parse` gives it: the
 * schema fills every absent part with an empty one, which is the difference
 * this asks about.
 */
export function omittedParts(raw: Raw): OmittedPart[] {
  const manifest = ownValue(raw, "manifest");
  const included = (section: string) => {
    const entry = isRecord(manifest) ? ownValue(manifest, section) : undefined;
    return isRecord(entry) ? entry.included : undefined;
  };
  const declared = new Set<SectionKey>();
  if (included("mentalHealth") === "omitted") {
    declared.add("mentalHealthAssessments");
  }
  if (included("consent") === "omitted") declared.add("consentReceipts");
  // A personal export lists documents without their bytes. One that lists any
  // is refused (`findIncompleteDocument`), so this is one that lists none.
  const withoutDocuments =
    included("documents") === "metadata-only" &&
    isEmpty(ownValue(raw, "documents"));
  if (withoutDocuments) {
    for (const key of ["documents", ...DOCUMENT_LINKS] as const) {
      declared.add(key);
    }
  }

  const parts: OmittedPart[] = [];
  for (const key of Object.keys(SECTION_MODELS) as SectionKey[]) {
    const value = ownValue(raw, key);
    const elsewhere = SAID_ELSEWHERE[key];
    const absent =
      value === undefined &&
      !(elsewhere !== undefined && ownValue(raw, elsewhere) != null);
    if (absent || (declared.has(key) && isEmpty(value))) {
      parts.push({ key, models: SECTION_MODELS[key], nested: false });
    }
  }
  for (const { section, keys, model } of NESTED_SECTIONS) {
    const entries = ownValue(raw, section);
    if (!Array.isArray(entries) || entries.length === 0) continue;
    const spoken = entries.some(
      (entry) =>
        isRecord(entry) &&
        keys.some((key) => ownValue(entry, key) !== undefined),
    );
    if (
      !spoken ||
      (withoutDocuments && model === "CoachConversationDocument")
    ) {
      parts.push({
        key: `${section}.${keys[0]}`,
        models: [model],
        nested: true,
      });
    }
  }
  return parts;
}

/** The models whose deletes the restore passes over. */
export function sparedModels(
  parts: readonly OmittedPart[],
): ReadonlySet<SectionModel> {
  return new Set(
    parts.filter((part) => !part.nested).flatMap((part) => part.models),
  );
}

/** Their tables. */
export const tablesOf = (
  models: ReadonlySet<SectionModel>,
): ReadonlySet<string> =>
  new Set([...models].map((model) => SECTION_TABLES[model]));

/**
 * The restore's transaction with the deletes of the spared models taken out.
 * Done here and not at each delete, so a step cannot forget to ask.
 */
export function sparing(tx: Tx, spared: ReadonlySet<SectionModel>): Tx {
  if (spared.size === 0) return tx;
  const delegates = new Set(
    [...spared].map((model) => model[0]!.toLowerCase() + model.slice(1)),
  );
  const nothing = async () => ({ count: 0 });
  return new Proxy(tx, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (typeof name === "string" && delegates.has(name)) {
        return new Proxy(value as object, {
          get: (delegate, call) =>
            call === "deleteMany" ? nothing : Reflect.get(delegate, call),
        });
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** A table whose rows wait in a temporary copy. */
interface WaitingTable {
  /** The part the file lacks; null for deletion marks, which nobody misses. */
  part: string | null;
  /** Which of the account's rows wait, seen as `c`. All, when absent. */
  rows?: string;
  /** Not put back when this holds once the file is written. */
  unless?: string;
  table: string;
  owned: string;
  /** Its references to rows the restore replaces. */
  replaced: ForeignKeyRow[];
  key: string[];
  nullable: ReadonlySet<string>;
}

const copyOf = (table: string) => `restore_omitted_${table}`;
const namesOf = (table: string) => `restore_names_${table}`;

const sameRow = ({ key }: WaitingTable) =>
  key.map((column) => `t.${column} = c.${column}`).join(" AND ");

const parentThere = (fk: ForeignKeyRow) =>
  `EXISTS (SELECT 1 FROM ${fk.parent} p WHERE p.${fk.parent_col} = c.${fk.child_col})`;

/** The primary key of each table, and the columns that may be empty. */
async function readColumns(tx: Tx, tables: readonly string[]) {
  const rows = await tx.$queryRaw<
    Array<{ table: string; column: string; key: boolean; nullable: boolean }>
  >`
    SELECT r.relname AS "table", a.attname AS "column",
           coalesce(a.attnum = ANY(i.indkey), false) AS "key",
           NOT a.attnotnull AS "nullable"
      FROM pg_class r
      JOIN pg_namespace n ON n.oid = r.relnamespace
      JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_index i ON i.indrelid = r.oid AND i.indisprimary
     WHERE n.nspname = current_schema() AND r.relkind = 'r'
       AND r.relname = ANY(${[...tables]}::text[])
     ORDER BY a.attnum`;
  return (table: string) => {
    const own = rows.filter((row) => row.table === table);
    return {
      names: new Set(own.map((row) => row.column)),
      key: own.filter((row) => row.key).map((row) => row.column),
      nullable: new Set(
        own.filter((row) => row.nullable).map((row) => row.column),
      ),
    };
  };
}

/** The account's own rows of a table, seen as `c`; `$1` is the owner. */
function ownedBy(
  table: string,
  foreignKeys: readonly ForeignKeyRow[],
  nullable: ReadonlySet<string>,
): string {
  const own = foreignKeys.filter((fk) => fk.child === table);
  if (own.some((fk) => fk.child_owned)) return "c.user_id = $1";
  // Without an owner of its own, a row belongs to whoever owns the row it
  // cannot be without.
  const parent = own.find(
    (fk) => fk.parent_owned && !nullable.has(fk.child_col),
  );
  if (!parent) throw new Error(`No owner is known for the rows of ${table}`);
  return `c.${parent.child_col} IN (SELECT ${parent.parent_col} FROM ${parent.parent} WHERE user_id = $1)`;
}

/** The entries other parts hang off, and the section a file lists them in. */
const NAMED_ENTRIES = { medications: "medications", biomarkers: "biomarkers" };

/**
 * The tables whose entries the file gives by name alone, as a person's own
 * export does for the lab markers, and did for the medications once. An entry
 * the restore wrote is then the one of the same name.
 */
function givenByName(raw: Raw): string[] {
  return Object.entries(NAMED_ENTRIES).flatMap(([section, table]) => {
    const entries = ownValue(raw, section);
    return Array.isArray(entries) &&
      !entries.some(
        (entry) =>
          isRecord(entry) &&
          (ownValue(entry, "id") ?? ownValue(entry, "ref")) != null,
      )
      ? [table]
      : [];
  });
}

/** What {@link setAsideOmittedRows} hands to {@link putBackOmittedRows}. */
export interface OmittedRows {
  /** The table each part is counted in. */
  parts: ReadonlyArray<{ key: string; table: string; owned: string }>;
  waiting: readonly WaitingTable[];
  /** {@link givenByName} */
  byName: readonly string[];
}

// Every name spliced below is a literal of `backup-section-models.ts` or a
// catalogue name `listForeignKeys` has checked; the values are bound.

/** Before the first delete. */
export async function setAsideOmittedRows(
  tx: Tx,
  ownerId: string,
  parts: readonly OmittedPart[],
  raw: Raw,
  retargeted: boolean,
): Promise<OmittedRows> {
  const inPlace = isOwnExportInPlace(raw, retargeted);
  if (parts.length === 0 && !inPlace) {
    return { parts: [], waiting: [], byName: [] };
  }
  const foreignKeys = await listForeignKeys(tx);
  const staying = tablesOf(sparedModels(parts));
  // Only what a restore empties can take a row along or cut its link.
  const emptied = new Set<string>(
    Object.values(SECTION_TABLES).filter((table) => !staying.has(table)),
  );
  const columns = await readColumns(tx, Object.values(SECTION_TABLES));
  const describe = (table: string) => {
    const { key, nullable } = columns(table);
    return {
      table,
      key,
      nullable,
      owned: ownedBy(table, foreignKeys, nullable),
    };
  };
  const found = parts.flatMap((part) =>
    part.models.flatMap((model) => {
      const table = SECTION_TABLES[model];
      const replaced = foreignKeys.filter(
        (fk) =>
          fk.child === table && fk.parent !== table && emptied.has(fk.parent),
      );
      return replaced.length > 0
        ? [{ part: part.key, replaced, ...describe(table) }]
        : [];
    }),
  );
  const marks = inPlace
    ? markedTables(emptied, (table) => columns(table).names)
        .filter(({ table }) => !found.some((entry) => entry.table === table))
        .map((marked) => ({
          part: null,
          ...marked,
          ...describe(marked.table),
          replaced: foreignKeys.filter(
            (fk) => fk.child === marked.table && emptied.has(fk.parent),
          ),
        }))
    : [];
  const waiting = parentsFirst([...found, ...marks]);
  for (const { table, owned, rows = "true" } of waiting) {
    await tx.$executeRawUnsafe(
      `CREATE TEMP TABLE ${copyOf(table)} (LIKE ${table}) ON COMMIT DROP`,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO ${copyOf(table)} SELECT c.* FROM ${table} c WHERE ${owned} AND ${rows} FOR UPDATE OF c`,
      ownerId,
    );
  }
  const byName = givenByName(raw);
  for (const table of byName) {
    await tx.$executeRawUnsafe(
      `CREATE TEMP TABLE ${namesOf(table)} (id text, name text) ON COMMIT DROP`,
    );
    await tx.$executeRawUnsafe(
      `INSERT INTO ${namesOf(table)} SELECT id, name FROM ${table} WHERE user_id = $1`,
      ownerId,
    );
  }
  return {
    parts: parts.map(({ key, models }) => {
      const { table, owned } = describe(SECTION_TABLES[models[0]!]);
      return { key, table, owned };
    }),
    waiting,
    byName,
  };
}

/** Notes which entry came back under another id, where one name fits one. */
async function followNames(tx: Tx, ownerId: string, table: string) {
  const names = namesOf(table);
  await tx.$executeRawUnsafe(
    `INSERT INTO restore_moved
     SELECT '${table}', k.id, min(w.id) FROM ${names} k
       JOIN ${table} w ON w.user_id = $1 AND w.name = k.name
      WHERE NOT EXISTS (SELECT 1 FROM ${table} s WHERE s.id = k.id)
        AND NOT EXISTS (SELECT 1 FROM ${names} o WHERE o.name = k.name AND o.id <> k.id)
      GROUP BY k.id HAVING count(*) = 1`,
    ownerId,
  );
}

/** A row goes back after the waiting row it points at. */
function parentsFirst(tables: readonly WaitingTable[]): WaitingTable[] {
  const ordered: WaitingTable[] = [];
  const visit = (entry: WaitingTable, above: readonly string[]) => {
    if (ordered.includes(entry) || above.includes(entry.table)) return;
    for (const other of tables) {
      if (entry.replaced.some((fk) => fk.parent === other.table)) {
        visit(other, [...above, entry.table]);
      }
    }
    ordered.push(entry);
  };
  for (const entry of tables) visit(entry, []);
  return ordered;
}

/**
 * After the file is written and `followParents` has noted which workouts and
 * medications came back under another id. What stayed is counted in `log`, and
 * so is what hung off a row that did not come back.
 */
export async function putBackOmittedRows(
  tx: Tx,
  ownerId: string,
  { parts, waiting, byName }: OmittedRows,
  log: RestoreSkipLog,
): Promise<void> {
  for (const table of byName) await followNames(tx, ownerId, table);
  for (const entry of waiting) {
    const lost = await putBack(tx, entry);
    if (lost > 0 && entry.part !== null) {
      log.push({ catalogue: "relationLink", key: entry.part, links: lost });
    }
  }
  for (const { key, table, owned } of parts) {
    const [row] = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM ${table} c WHERE ${owned}`,
      ownerId,
    );
    if (row!.n > 0) {
      log.push({ catalogue: "leftUnchanged", key, links: row!.n });
    }
  }
}

/** Fill in one table's rows and links; answers how many found no place. */
async function putBack(tx: Tx, entry: WaitingTable): Promise<number> {
  const { table, replaced, nullable, unless } = entry;
  const copy = copyOf(table);
  const required = replaced.filter((fk) => !nullable.has(fk.child_col));
  const optional = replaced.filter((fk) => nullable.has(fk.child_col));
  for (const fk of replaced) {
    await tx.$executeRawUnsafe(
      `UPDATE ${copy} c SET ${fk.child_col} = m.new_id FROM restore_moved m WHERE m.parent = $1 AND m.old_id = c.${fk.child_col}`,
      fk.parent,
    );
  }
  let lost = 0;
  for (const fk of optional) {
    lost += await tx.$executeRawUnsafe(
      `UPDATE ${copy} c SET ${fk.child_col} = NULL WHERE c.${fk.child_col} IS NOT NULL AND NOT ${parentThere(fk)}`,
    );
  }
  await tx.$executeRawUnsafe(
    `INSERT INTO ${table} SELECT c.* FROM ${copy} c WHERE ${[
      `NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${sameRow(entry)})`,
      ...required.map(parentThere),
      ...(unless ? [`NOT ${unless}`] : []),
    ].join(" AND ")} ON CONFLICT DO NOTHING`,
  );
  // An entry the file brings back is as the file has it, links included.
  if (entry.part === null) return 0;
  for (const fk of optional) {
    await tx.$executeRawUnsafe(
      `UPDATE ${table} t SET ${fk.child_col} = c.${fk.child_col} FROM ${copy} c WHERE ${sameRow(entry)} AND t.${fk.child_col} IS NULL AND c.${fk.child_col} IS NOT NULL`,
    );
  }
  const [row] = await tx.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT count(*)::int AS n FROM ${copy} c WHERE NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${sameRow(entry)})`,
  );
  return lost + row!.n;
}

/** The documents that still have no text, so no kept one is read again. */
export async function documentsWithoutText(
  tx: Tx,
  documentIds: string[],
): Promise<string[]> {
  if (documentIds.length === 0) return documentIds;
  const read = new Set(
    (
      await tx.documentContentIndex.findMany({
        where: { documentId: { in: documentIds } },
        select: { documentId: true },
      })
    ).map((row) => row.documentId),
  );
  return documentIds.filter((id) => !read.has(id));
}
