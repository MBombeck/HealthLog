/**
 * Pair guard binding `prisma/schema.prisma`'s `VaccinationRecord` model to
 * the backup, through both ends.
 *
 * The sibling of `imaging-backup-completeness.test.ts`: every scalar column
 * of the schema block is seeded with a distinct value, the row goes through
 * `buildVaccinationsBackupSection` (disaster-recovery and portable) and the
 * payload schema, and `restoreVaccinationsData` must write each column back
 * with the value it started with. A column added to the model and not
 * carried shows up here by name, in either format.
 *
 * Mutation check: drop the `lotExpiresOn:` line from the restore in
 * `src/lib/export/vaccinations-backup.ts`, or from its select, and this goes
 * red naming the column.
 */
import { describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { decryptFromBytes, encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import {
  buildVaccinationsBackupSection,
  restoreVaccinationsData,
} from "@/lib/export/vaccinations-backup";
import type { RestoreSkipLog } from "@/lib/export/restore-skips";
import { parseBackupPayload } from "@/lib/validations/backup";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { readSource } from "./helpers/source-files";

const MODEL = "VaccinationRecord";
const SCHEMA = readSource("prisma/schema.prisma", [`model ${MODEL} {`]);

/** Columns the backup is right to leave out, each with its reason. */
const EXCLUDED: Record<string, string> = {
  userId: "user-scoped backup; the owner is the restoring account",
};

/** A portable file carries live rows only, so it has no tombstone to keep. */
const PORTABLE_EXCLUDED: Record<string, string> = {
  deletedAt:
    "a portable export omits tombstones so a restore cannot revive them",
};

function scalarFields(): Array<{ name: string; type: string }> {
  const start = SCHEMA.indexOf(`model ${MODEL} {`);
  expect(start, `model ${MODEL} not found`).toBeGreaterThan(-1);
  const block = SCHEMA.slice(start, SCHEMA.indexOf("\n}", start));
  const models = new Set(
    [...SCHEMA.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]),
  );
  const out: Array<{ name: string; type: string }> = [];
  for (const raw of block.split("\n").slice(1)) {
    const line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("@@")) continue;
    const m = /^(\w+)\s+(\w+)(\[\])?/.exec(line);
    if (!m || m[3] || models.has(m[2]) || line.includes("@relation")) continue;
    out.push({ name: m[1], type: m[2] });
  }
  expect(out.length).toBeGreaterThan(3);
  return out;
}

const ENUM_VALUE: Record<string, string> = {
  VaccinationSite: "RIGHT_THIGH",
};

/** A distinct, non-default value per column, at UTC midnight for dates. */
function seedRow(): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  scalarFields().forEach(({ name, type }, i) => {
    if (type === "String") row[name] = `${name}-value`;
    else if (type === "Int") row[name] = i + 2;
    else if (type === "DateTime")
      row[name] = new Date(Date.UTC(2025, 0, 2 + i));
    else if (type === "Bytes") row[name] = encryptToBytes(`${name} text`);
    else if (type in ENUM_VALUE) row[name] = ENUM_VALUE[type];
    else throw new Error(`no seed for ${MODEL}.${name}: ${type}`);
  });
  return row;
}

function comparable(value: unknown): unknown {
  if (value instanceof Uint8Array) return decryptFromBytes(value);
  if (value instanceof Date) return value.toISOString();
  return value;
}

async function roundTrip(purpose: "disaster-recovery" | "portable-export") {
  const dose = seedRow();
  const source = {
    customVaccine: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: dose.customVaccineId,
          name: "Own vaccine",
          components: [],
          typicalSeriesDoses: null,
          boosterIntervalMonths: null,
          createdAt: new Date(Date.UTC(2025, 0, 1)),
          updatedAt: new Date(Date.UTC(2025, 0, 1)),
          deletedAt: null,
        },
      ]),
    },
    vaccinationRecord: { findMany: vi.fn().mockResolvedValue([dose]) },
    vaccinationDocumentLink: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const section = await buildVaccinationsBackupSection(
    source as unknown as Pick<
      PrismaClient,
      "vaccinationRecord" | "vaccinationDocumentLink" | "customVaccine"
    >,
    "owner",
    { purpose },
  );
  const parsed = parseBackupPayload({
    schemaVersion: "2",
    exportedAt: new Date().toISOString(),
    userId: "owner",
    ...section,
  });

  const writes: Array<Record<string, unknown>> = [];
  const ids = (id: unknown) => vi.fn().mockResolvedValue([{ id }]);
  const tx = {
    vaccinationDocumentLink: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    vaccinationRecord: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: async ({
        data,
      }: {
        data: Array<Record<string, unknown>>;
      }) => {
        writes.push(...data);
        return { count: data.length };
      },
    },
    customVaccine: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    practitioner: { findMany: ids(dose.practitionerId) },
    encounter: { findMany: ids(dose.encounterId) },
    measurementReminder: { findMany: ids(dose.reminderId) },
    inboundDocument: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const skips: RestoreSkipLog = [];
  await restoreVaccinationsData(
    tx as unknown as Prisma.TransactionClient,
    "owner",
    parsed,
    skips,
  );
  expect(skips).toEqual([]);
  return { dose, written: writes[0] };
}

describe.each(["disaster-recovery", "portable-export"] as const)(
  "vaccination backup completeness (%s)",
  (purpose) => {
    it("restores every VaccinationRecord column with the value it left with", async () => {
      const { dose, written } = await roundTrip(purpose);
      expect(written, `${MODEL} was not written`).toBeDefined();
      const skip = {
        ...EXCLUDED,
        ...(purpose === "portable-export" ? PORTABLE_EXCLUDED : {}),
      };
      const missing: string[] = [];
      for (const { name } of scalarFields()) {
        if (name in skip) continue;
        if (comparable(written![name]) !== comparable(dose[name])) {
          missing.push(name);
        }
      }
      expect(missing).toEqual([]);
    });
  },
);

describe("vaccination backup exclusions", () => {
  it("gives every excluded column a reason and names a real column", () => {
    const names = new Set(scalarFields().map((f) => f.name));
    for (const [column, reason] of Object.entries({
      ...EXCLUDED,
      ...PORTABLE_EXCLUDED,
    })) {
      expect(names.has(column), `${MODEL}.${column}`).toBe(true);
      expect(reason.length).toBeGreaterThan(20);
    }
  });
});
