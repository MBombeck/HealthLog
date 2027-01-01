/**
 * Which record an entry of HealthLog's own file already is.
 *
 * Up to 1.50.3 an import remembered such an entry by its place in the list
 * (`med-1`), and the same place is another record in the next file. So the
 * place counts only for the very file it was written from, which the import
 * job names by its SHA-256: there it finds the record whatever the person
 * edited since. In any other file an entry is the record that says the same,
 * one entry per record, or else the one record the person edited that it can
 * be. Where two are possible it is written: a record too many is seen, a
 * missing one is not. That is why the edited record must also share the date.
 *
 * Whatever is found is remembered by content from then on.
 */
import { prisma } from "@/lib/db";
import { ownValue } from "@/lib/own-key";
import { importRevives } from "@/lib/sync/tombstone-repost";
import { fhirLabExternalId } from "@/lib/labs/fhir-import/external-id";
import type { MappedFhirLab } from "@/lib/labs/fhir-import/types";
import { readingKind } from "@/lib/labs/marker-name-match";
import { loadMarkerIndex, resolveInIndex } from "@/lib/labs/biomarker-resolve";

import {
  FHIR_BUNDLE_IMPORT_KIND,
  RECORD_FILE_IMPORT_SOURCE,
} from "../file-import/kinds";
import type { ImportedMeasurement } from "../file-import/write-measurements";
import type { Json } from "./fields";
import { OWN_EXPORT } from "./own-export";
import {
  buildRecord,
  resourceKey,
  type Built,
  type RecordMatch,
  type RecordResourceType,
} from "./records";

/** What an earlier version keyed an entry of our file under (1.49.1, 1.49.0). */
export const OLD_ISSUERS = ["urn", "bundle:unnamed"] as const;

/** More places than a list of our export had; each is a digest to compare. */
const PLACES = 5_000;
/** Readings looked up in one query. */
const CHUNK = 500;
const PLACE_PREFIX: Record<string, readonly string[]> = {
  Condition: ["condition"],
  MedicationStatement: ["med"],
  Encounter: ["encounter", "seizure-encounter"],
};

/** The time of an earlier import of the same bytes. */
export interface EarlierRun {
  from: Date;
  to: Date;
}

/** Earlier imports of this very file, and whether one was the first of all. */
export async function earlierRuns(
  userId: string,
  sha256: string,
): Promise<{ runs: EarlierRun[]; first: boolean }> {
  const jobs = await prisma.importJob.findMany({
    where: { userId, kind: FHIR_BUNDLE_IMPORT_KIND },
    orderBy: { startedAt: "asc" },
    select: { uploadSha256: true, startedAt: true, completedAt: true },
  });
  const runs = jobs.flatMap((job) =>
    job.uploadSha256 === sha256 && job.completedAt
      ? [{ from: job.startedAt, to: job.completedAt }]
      : [],
  );
  return { runs, first: runs.length > 0 && jobs[0].uploadSha256 === sha256 };
}

const within = (runs: readonly EarlierRun[], at: Date) =>
  runs.some((run) => run.from <= at && at <= run.to);

/** Pairs in which each side has the other as its only possibility. */
function onlyPairs<E>(wanted: Map<E, string[]>): Map<E, string> {
  const times = new Map<string, number>();
  for (const ids of wanted.values()) {
    for (const id of ids) times.set(id, (times.get(id) ?? 0) + 1);
  }
  const pairs = new Map<E, string>();
  for (const [entry, ids] of wanted) {
    if (ids.length === 1 && times.get(ids[0]) === 1) pairs.set(entry, ids[0]);
  }
  return pairs;
}

interface Entry {
  type: RecordResourceType;
  resource: Json;
}

/** The ledger key of every entry, and the record it is when there is one. */
export async function matchOwnRecords(input: {
  userId: string;
  entries: readonly Entry[];
  runs: readonly EarlierRun[];
  now: Date;
  tz: string;
}): Promise<Map<Json, RecordMatch>> {
  const { userId, runs } = input;
  const matches = new Map<Json, RecordMatch>();
  if (input.entries.length === 0) return matches;

  const ledger = await prisma.fhirImportedResource.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: {
      resourceType: true,
      resourceKey: true,
      recordId: true,
      createdAt: true,
    },
  });
  const byKey = new Map(ledger.map((c) => [c.resourceKey, c]));
  const claims = new Map<string, typeof ledger>();
  for (const claim of ledger) {
    const held = claims.get(claim.recordId);
    if (held) held.push(claim);
    else claims.set(claim.recordId, [claim]);
  }

  const taken = new Set<string>();
  const times = new Map<string, number>();
  let open: Array<Entry & { built: Built; key: string }> = [];
  for (const { type, resource } of input.entries) {
    const built = buildRecord(type, resource, input.now, input.tz);
    if ("skip" in built) continue;
    // The same thing entered twice is two records.
    const content = built.content ?? built.fallback;
    const nth = (times.get(`${type}|${content}`) ?? 0) + 1;
    times.set(`${type}|${content}`, nth);
    const key = resourceKey(
      OWN_EXPORT,
      type,
      {},
      nth === 1 ? content : `${content}|${nth}`,
    );
    matches.set(resource, { key });
    const held = byKey.get(key);
    if (held) taken.add(held.recordId);
    else open.push({ type, resource, built, key });
  }
  const adopt = (entry: (typeof open)[number], recordId: string) => {
    taken.add(recordId);
    matches.set(entry.resource, { key: entry.key, recordId });
  };

  // The same file: its place names the record, if that run wrote it.
  open = open.filter((entry) => {
    for (const issuer of OLD_ISSUERS) {
      const claim = byKey.get(
        resourceKey(issuer, entry.type, entry.resource, ""),
      );
      if (!claim || taken.has(claim.recordId)) continue;
      if (!within(runs, claims.get(claim.recordId)![0].createdAt)) continue;
      adopt(entry, claim.recordId);
      return false;
    }
    return true;
  });

  // An imported record that says the same.
  const rest: typeof open = [];
  for (const entry of open) {
    const same = (await entry.built.same(userId))
      .filter((id) => claims.has(id) && !taken.has(id))
      .sort(
        (a, b) =>
          claims.get(a)![0].createdAt.getTime() -
          claims.get(b)![0].createdAt.getTime(),
      );
    if (same.length > 0) adopt(entry, same[0]);
    else rest.push(entry);
  }

  // One the person edited since an import that kept only its place.
  const places = new Map<string, Set<string>>();
  const byPlaceOnly = (type: string, id: string) => {
    let keys = places.get(type);
    if (!keys) {
      keys = new Set();
      for (const prefix of ownValue(PLACE_PREFIX, type) ?? []) {
        for (let n = 1; n <= PLACES; n += 1) {
          for (const issuer of OLD_ISSUERS) {
            keys.add(resourceKey(issuer, type, { id: `${prefix}-${n}` }, ""));
          }
        }
      }
      places.set(type, keys);
    }
    return claims.get(id)!.every((c) => keys.has(c.resourceKey));
  };
  const wanted = new Map<(typeof open)[number], string[]>();
  for (const entry of rest) {
    const alike = (await entry.built.alike?.(userId)) ?? [];
    const ids = alike
      .filter(
        (row) =>
          claims.has(row.id) &&
          !taken.has(row.id) &&
          row.updatedAt > claims.get(row.id)![0].createdAt &&
          byPlaceOnly(entry.type, row.id),
      )
      .map((row) => row.id);
    if (ids.length > 0) wanted.set(entry, ids);
  }
  for (const [entry, recordId] of onlyPairs(wanted)) adopt(entry, recordId);
  return matches;
}

/** A reading of our file, and the identities earlier versions gave it. */
export interface OwnVital extends ImportedMeasurement {
  old: string[];
}

/**
 * Measurements an earlier version brought take their new identity: one this
 * very file wrote, edited or not, and a deleted one that says the same, which
 * the writer then brings back as every file import does.
 */
export async function adoptOwnVitals(
  userId: string,
  vitals: readonly OwnVital[],
  runs: readonly EarlierRun[],
): Promise<void> {
  for (let at = 0; at < vitals.length; at += CHUNK) {
    await adoptVitals(userId, vitals.slice(at, at + CHUNK), runs);
  }
}

async function adoptVitals(
  userId: string,
  vitals: readonly OwnVital[],
  runs: readonly EarlierRun[],
): Promise<void> {
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      source: RECORD_FILE_IMPORT_SOURCE,
      OR: [
        { externalId: { in: vitals.flatMap((v) => [v.externalId, ...v.old]) } },
        {
          deletedAt: { not: null },
          measuredAt: { in: vitals.map((v) => v.measuredAt) },
        },
      ],
    },
    select: {
      id: true,
      type: true,
      value: true,
      measuredAt: true,
      externalId: true,
      createdAt: true,
      deletedAt: true,
    },
  });
  const held = new Map(
    rows.map((row) => [`${row.type}|${row.externalId}`, row]),
  );
  const taken = new Set<string>();
  for (const { type, externalId, old, measuredAt, value } of vitals) {
    if (held.has(`${type}|${externalId}`)) continue;
    const row =
      old
        .map((id) => held.get(`${type}|${id}`))
        .find((r) => r && !taken.has(r.id) && within(runs, r.createdAt)) ??
      rows.find(
        (r) =>
          importRevives(r, "file-import") &&
          !taken.has(r.id) &&
          r.type === type &&
          r.value === value &&
          r.measuredAt.getTime() === measuredAt.getTime(),
      );
    if (!row) continue;
    await prisma.measurement.update({
      where: { id: row.id },
      data: { externalId },
    });
    taken.add(row.id);
    held.set(`${type}|${externalId}`, row);
  }
}

/** The lab results of an earlier import, by the rules of the records above. */
export async function adoptOwnLabs(
  userId: string,
  labs: ReadonlyArray<{ reading: MappedFhirLab; old: string[] }>,
  run: { runs: readonly EarlierRun[]; first: boolean },
): Promise<void> {
  if (labs.length === 0) return;
  const source = RECORD_FILE_IMPORT_SOURCE;
  const rows = await prisma.labResult.findMany({
    where: {
      userId,
      source,
      OR: [
        {
          externalId: {
            in: labs.flatMap((l) => [l.reading.externalId, ...l.old]),
          },
        },
        { takenAt: { in: labs.map((l) => l.reading.takenAt) } },
      ],
    },
  });
  const held = new Map(rows.map((row) => [row.externalId, row]));
  const taken = new Set<string>();
  const named = new Set<string>();
  const adopt = async (reading: MappedFhirLab, id: string) => {
    taken.add(id);
    // The same result twice in one file is one result.
    if (named.has(reading.externalId)) return;
    named.add(reading.externalId);
    await prisma.labResult.update({
      where: { id },
      data: { externalId: reading.externalId },
    });
  };

  let open = labs.filter(({ reading }) => {
    const row = held.get(reading.externalId);
    if (row) taken.add(row.id);
    return !row;
  });
  const rest: typeof open = [];
  for (const lab of open) {
    const row = lab.old.map((id) => held.get(id)).find(Boolean);
    if (row && !taken.has(row.id) && within(run.runs, row.createdAt)) {
      await adopt(lab.reading, row.id);
    } else rest.push(lab);
  }
  open = rest;
  if (open.length === 0) return;

  // A deleted result whose row is gone left its old identity behind. Only the
  // first file ever imported is sure to have given it.
  if (run.first) {
    const gone = await prisma.labResultImportKey.findMany({
      where: { userId, source, externalId: { in: open.flatMap((l) => l.old) } },
      select: { externalId: true },
    });
    const keys = new Set(gone.map((g) => g.externalId));
    await prisma.labResultImportKey.createMany({
      data: open
        .filter((l) => l.old.some((id) => keys.has(id)))
        .map((l) => ({ userId, source, externalId: l.reading.externalId })),
      skipDuplicates: true,
    });
  }

  const index = await loadMarkerIndex(prisma, userId);
  const sameTest = (reading: MappedFhirLab, row: (typeof rows)[number]) =>
    row.takenAt.getTime() === reading.takenAt.getTime() &&
    (row.analyte.toLowerCase() === reading.analyte.toLowerCase() ||
      (row.biomarkerId !== null &&
        row.biomarkerId ===
          resolveInIndex(index, reading.analyte, reading.unit, {
            catalogKey: reading.catalogKey,
            resultKind: readingKind(reading.valueText),
          })?.marker.id));
  const sameValue = (reading: MappedFhirLab, row: (typeof rows)[number]) =>
    (row.sourceValue ?? row.value ?? row.valueText) ===
    (reading.value ?? reading.valueText);
  const wanted = new Map<(typeof open)[number], string[]>();
  for (const lab of open) {
    const alike = rows.filter(
      (row) => !taken.has(row.id) && sameTest(lab.reading, row),
    );
    const exact = alike.find((row) => sameValue(lab.reading, row));
    // Named by its content now, it is still found once it is edited.
    if (exact && oldLabIds().has(exact.externalId!)) {
      await adopt(lab.reading, exact.id);
    } else if (exact) taken.add(exact.id);
    else
      wanted.set(
        lab,
        alike.map((row) => row.id),
      );
  }
  const edited = new Map(
    rows
      .filter(
        (row) =>
          row.updatedAt > row.createdAt && oldLabIds().has(row.externalId!),
      )
      .map((row) => [row.id, row]),
  );
  for (const [lab, ids] of wanted) {
    wanted.set(
      lab,
      ids.filter((id) => edited.has(id) && !taken.has(id)),
    );
  }
  for (const [lab, id] of onlyPairs(wanted)) await adopt(lab.reading, id);
}

let labIds: Set<string> | undefined;
/** The identity of every place a lab result could have had. */
function oldLabIds(): Set<string> {
  if (labIds) return labIds;
  labIds = new Set();
  for (let n = 1; n <= PLACES; n += 1) {
    for (const sourceURL of OLD_ISSUERS) {
      labIds.add(
        fhirLabExternalId({
          sourceURL,
          resourceId: `obs-${n}`,
          analyte: "",
          takenAt: new Date(0),
          value: null,
          valueText: null,
        }),
      );
    }
  }
  return labIds;
}
