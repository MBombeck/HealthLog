/**
 * What a file leaves out stays as it is in the account, and the result says so.
 *
 * Until 1.51.0 a person's own "Full backup", restored into the same account,
 * took the questionnaires and the consents with it although its manifest
 * declares both as left out, and a copy from before an update took whatever
 * the update had added. Each case restores a real file into an account that
 * holds a row of every kind and compares whole rows, table by table.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { encrypt } from "@/lib/crypto";
import {
  NESTED_SECTIONS,
  SECTION_MODELS,
  SECTION_TABLES,
  type SectionKey,
  type SectionModel,
} from "@/lib/export/backup-section-models";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { omittedParts } from "@/lib/export/restore-omitted";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";

import {
  OWNER_ID,
  createOwner,
  seedColumnShapes,
  seedEveryTwoEndedModel,
} from "./backup-fixture";
import { getPrismaClient, truncateAllTables } from "./setup";

type File = Record<string, unknown>;
type Rows = Record<string, unknown[]>;

const sections = Object.keys(SECTION_MODELS) as SectionKey[];
const tableOf = (model: SectionModel) => SECTION_TABLES[model];
const SLOW = 300_000;

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  // Catalogue rows survive the truncation.
  await getPrismaClient().illnessSymptom.deleteMany({
    where: { key: "round_trip_cough" },
  });
});

/** One account with a row in every table a backup speaks for. */
async function fullAccount() {
  const prisma = getPrismaClient();
  await createOwner(prisma);
  await seedEveryTwoEndedModel(prisma);
  await seedColumnShapes(prisma);
}

/** Every row of every table a backup speaks for, in a fixed order. */
async function everyRow(): Promise<Rows> {
  const out: Rows = {};
  for (const table of Object.values(SECTION_TABLES)) {
    out[table] = (
      await getPrismaClient().$queryRawUnsafe<Array<{ row: unknown }>>(
        `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
      )
    ).map(({ row }) => row);
  }
  return out;
}

/** What differs between two states of a table, for the failure message. */
function changedColumns(was: unknown[], is: unknown[]): string {
  if (was.length !== is.length) return `${was.length} to ${is.length} rows`;
  const columns = was.flatMap((row, at) => {
    const other = is[at] as File;
    return Object.entries(row as File)
      .filter(([key, value]) => String(value) !== String(other[key]))
      .map(([key, value]) => `${key}: ${value} to ${other[key]}`);
  });
  return [...new Set(columns)].join(", ");
}

async function fileOf(
  purpose: "portable-export" | "disaster-recovery",
): Promise<File> {
  const { payload } = await buildFullBackupPayload(
    getPrismaClient(),
    OWNER_ID,
    { purpose },
  );
  return JSON.parse(JSON.stringify(payload)) as File;
}

async function restoreFile(file: File, userId = OWNER_ID) {
  const prisma = getPrismaClient();
  await prisma.dataBackup.deleteMany({});
  const { id } = await prisma.dataBackup.create({
    data: {
      userId,
      type: "MANUAL_UPLOAD_1",
      data: encrypt(JSON.stringify(file)),
    },
  });
  const outcome = await restoreBackup({
    backup: await prisma.dataBackup.findUniqueOrThrow({
      where: { id },
      select: STORED_BACKUP_SELECT,
    }),
    actorUserId: userId,
    ipAddress: null,
    restoreInstanceSettings: false,
  });
  if (!outcome.ok) {
    const refusal = await prisma.auditLog.findFirst({
      where: { action: "admin.backups.restore.failed" },
      orderBy: { createdAt: "desc" },
    });
    throw new Error(`${outcome.message} ${JSON.stringify(refusal?.details)}`);
  }
  const { catalogueKeys, links } = outcome.response.skipped;
  const unchanged = catalogueKeys.filter(
    (entry) => entry.catalogue === "leftUnchanged",
  );
  return {
    unchanged: Object.fromEntries(
      unchanged.map((entry) => [entry.key, entry.links]),
    ),
    lost: catalogueKeys.filter((entry) => !unchanged.includes(entry)),
    links,
  };
}

/** A person's own export, made before the account had its first document. */
async function personalFile(): Promise<File> {
  const file = await fileOf("portable-export");
  for (const key of Object.keys(file)) {
    if (
      /^documents$|^documentConditionLinks$|^extractedFacts$|DocumentLinks$/.test(
        key,
      )
    ) {
      file[key] = [];
    }
  }
  for (const thread of file.coachConversations as File[]) {
    thread.attachments = [];
  }
  return file;
}

describe("a person's own file, back into the same account", () => {
  it(
    "leaves every kind it does not hold as it is, and names it",
    async () => {
      await fullAccount();
      const before = await everyRow();
      const { unchanged, links } = await restoreFile(await personalFile());
      const after = await everyRow();

      for (const model of [
        "MentalHealthAssessment",
        "ConsentReceipt",
        "InboundDocument",
        "DocumentContentIndex",
        "ExtractedFact",
      ] as const) {
        const table = tableOf(model);
        expect(before[table]!.length, table).toBeGreaterThan(0);
        expect(after[table], table).toEqual(before[table]);
      }
      expect(unchanged).toMatchObject({
        mentalHealthAssessments: before.mental_health_assessments!.length,
        consentReceipts: before.consent_receipts!.length,
        documents: before.inbound_documents!.length,
      });
      // Whatever else went is named, never silent.
      const gone = Object.keys(before).filter(
        (table) => before[table]!.length > 0 && after[table]!.length === 0,
      );
      expect({ gone, links }).toEqual({ gone: [], links: 0 });
    },
    SLOW,
  );

  it(
    "says for itself everything it holds less of than the server's copy",
    async () => {
      await fullAccount();
      const personal = await personalFile();
      const full = await fileOf("disaster-recovery");
      const isEmpty = (value: unknown) =>
        value == null || (Array.isArray(value) && value.length === 0);
      const silent = sections.filter(
        (key) => !isEmpty(full[key]) && isEmpty(personal[key]),
      );
      const declared = omittedParts(personal).map((part) => part.key);
      expect(silent.length).toBeGreaterThanOrEqual(2);
      expect(declared).toEqual(expect.arrayContaining(silent));
    },
    SLOW,
  );
});

describe("a person's own file from before a part existed", () => {
  it(
    "leaves what hangs off its entries with the entry of the same name",
    async () => {
      await fullAccount();
      const before = await everyRow();
      const file = await personalFile();
      // Before 1.43 a medication, and before 1.49 a dose, had its name alone.
      for (const entry of file.medications as File[]) delete entry.ref;
      for (const entry of file.intakeEvents as File[]) {
        delete entry.medicationRef;
      }
      for (const { section, keys } of NESTED_SECTIONS) {
        if (section !== "medications" && section !== "biomarkers") continue;
        for (const entry of file[section] as File[]) {
          for (const key of keys) delete entry[key];
        }
      }
      const { unchanged } = await restoreFile(file);
      const after = await everyRow();
      for (const { section, keys, model } of NESTED_SECTIONS) {
        if (section !== "medications" && section !== "biomarkers") continue;
        const table = tableOf(model);
        expect(before[table]!.length, table).toBeGreaterThan(0);
        expect(after[table]!.length, table).toBe(before[table]!.length);
        expect(unchanged).toHaveProperty([`${section}.${keys[0]}`]);
      }
    },
    SLOW,
  );
});

describe("a file from before a part existed", () => {
  /** Said under another key by such a file (`SAID_ELSEWHERE`). */
  const elsewhere = new Set<string>([
    "environmentHomes",
    "environmentHomeDays",
    "treatmentSeriesConditionLinks",
  ]);

  // Two restores a part: in shares, so that none comes near the time limit.
  const shares = [1, 2, 3, 4];

  it.each(shares)(
    "leaves each part as it is, one at a time (share %i)",
    async (share) => {
      let turn = 0;
      let checked = 0;
      await fullAccount();
      const full = await fileOf("disaster-recovery");
      const wrong: string[] = [];
      // The rest of the file still names rows of these three. No release
      // wrote such a file, and the restore refuses it whole.
      const refused = new Set(["medications", "cycles", "biomarkers"]);
      const check = async (
        part: string,
        file: File,
        models: readonly SectionModel[],
      ) => {
        if (turn++ % shares.length !== share - 1) return;
        checked += 1;
        const before = await everyRow();
        const unchanged = await restoreFile(file).then(
          (result) => result.unchanged,
          (error: Error) => error,
        );
        const after = await everyRow();
        for (const table of models.map(tableOf)) {
          const was = before[table]!;
          const is = after[table]!;
          if (JSON.stringify(is) !== JSON.stringify(was)) {
            wrong.push(`${part}: ${table} ${changedColumns(was, is)}`);
          }
        }
        if (unchanged instanceof Error) {
          if (!refused.has(part)) wrong.push(`${part}: ${unchanged.message}`);
        } else if (unchanged[part] !== before[tableOf(models[0]!)]!.length) {
          wrong.push(`${part}: not named (${JSON.stringify(unchanged)})`);
        }
        // What other parts lost with this one is back for the next.
        await restoreFile(full);
      };
      for (const key of sections) {
        if (elsewhere.has(key)) continue;
        const { [key]: _gone, manifest: _said, ...file } = full;
        await check(key, file, SECTION_MODELS[key]);
      }
      for (const { section, keys, model } of NESTED_SECTIONS) {
        const entries = (full[section] as File[]).map((entry) =>
          Object.fromEntries(
            Object.entries(entry).filter(([key]) => !keys.includes(key)),
          ),
        );
        await check(`${section}.${keys[0]}`, { ...full, [section]: entries }, [
          model,
        ]);
      }
      expect(wrong).toEqual([]);
      expect(checked).toBeGreaterThan(5);
    },
    SLOW,
  );

  it.each(["v1.46.1", "v1.50.2"])(
    "keeps what came after the server's copy from %s",
    async (release) => {
      await fullAccount();
      const before = await everyRow();
      const file = JSON.parse(
        readFileSync(
          resolve(__dirname, `../fixtures/golden-backups/${release}.json`),
          "utf8",
        ),
      ) as File;
      expect(file.userId).toBe(OWNER_ID);
      const { unchanged, lost } = await restoreFile(file);
      const after = await everyRow();
      const absent = sections.filter(
        (key) => !(key in file) && !elsewhere.has(key),
      );
      expect(absent.length).toBeGreaterThan(4);
      for (const key of absent) {
        const table = tableOf(SECTION_MODELS[key][0]);
        // The file lists documents, and the account's is not among them: it
        // goes, and the exam's link to it has nothing to hang on.
        if (table === "imaging_exam_document_links") {
          expect(lost).toContainEqual({
            catalogue: "relationLink",
            key,
            links: 1,
          });
          continue;
        }
        expect(after[table]!.length, table).toBe(before[table]!.length);
        expect(unchanged, key).toHaveProperty(key);
      }
    },
    SLOW,
  );
});

describe("what a file does speak for", () => {
  it(
    "is replaced: the server's copy brings all of it back and leaves nothing",
    async () => {
      await fullAccount();
      const full = await fileOf("disaster-recovery");
      await restoreFile(full);
      const before = await everyRow();
      const prisma = getPrismaClient();
      await prisma.lifeEvent.updateMany({ data: { category: "OTHER" } });
      await prisma.consentReceipt.deleteMany({});
      expect(await restoreFile(full)).toEqual({
        unchanged: {},
        lost: [],
        links: 0,
      });
      const after = await everyRow();
      expect(after.life_events).toEqual(before.life_events);
      expect(after.consent_receipts).toEqual(before.consent_receipts);
    },
    SLOW,
  );

  it(
    "is emptied when the file says there was nothing",
    async () => {
      await fullAccount();
      const full = await fileOf("disaster-recovery");
      const { unchanged } = await restoreFile({
        ...full,
        lifeEvents: [],
        mentalHealthAssessments: [],
      });
      const after = await everyRow();
      expect(after.life_events).toEqual([]);
      expect(after.mental_health_assessments).toEqual([]);
      expect(unchanged).toEqual({});
    },
    SLOW,
  );

  it(
    "says nothing about an account that has none of it",
    async () => {
      await fullAccount();
      const file = await personalFile();
      const prisma = getPrismaClient();
      await prisma.user.delete({ where: { id: OWNER_ID } });
      await createOwner(prisma);
      expect((await restoreFile(file)).unchanged).toEqual({});
    },
    SLOW,
  );
});
