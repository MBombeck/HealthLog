import {
  Prisma,
  type Measurement,
  type Prisma as PrismaTypes,
} from "@/generated/prisma/client";
import {
  insertNewMeasurementRows,
  overwriteMeasurementRows,
  type MeasurementOverwrite,
} from "@/lib/export/measurement-bulk-insert";
import { lockMeasurementUser } from "@/lib/export/restore-lock";
import {
  classifyRangeRejection,
  recordRangeRejections,
} from "@/lib/measurements/plausibility-gate";
import {
  confirmComputedAt,
  type ConfirmedTotal,
} from "@/lib/measurements/confirm-computed-at";
import { isLowerThanStored } from "@/lib/measurements/day-total-replaces";
import {
  aggregationAuthority,
  exactMatchFor,
  foreignTokenRow,
  heldByAnotherToken,
  isStaleStatsWrite,
  keepingSampleDetail,
  lockKeys,
  measurementWriteUnchanged,
  reconciledRow,
  sameNaturalIdentity,
  TOKEN_HOLDER_SELECT,
  WRITTEN_COLUMNS,
} from "@/lib/measurements/reconcile-rules";
import {
  deletedInHealthLog,
  deletionKeepsOut,
} from "@/lib/sync/tombstone-repost";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";
import { writeFailureKind, type WriteFailureKind } from "@/lib/prisma-errors";
import {
  MeasurementReconciliationError,
  type ExternalMeasurementWrite,
  type MeasurementReconciliationVerdict,
  type MeasurementReconciliationOptions,
} from "@/lib/measurements/reconcile-contract";

const SAVEPOINT = "measurement_identity_reconcile";

const rowSelect = {
  id: true,
  userId: true,
  type: true,
  source: true,
  measuredAt: true,
  sleepStage: true,
  externalId: true,
  deletedAt: true,
  appleHealthDeletedAt: true,
  deletedByPersonAt: true,
  aggregationProvenance: true,
  statsComputedAt: true,
} satisfies PrismaTypes.MeasurementSelect;

/** `rowSelect` plus every column an overwrite writes. */
const writtenSelect = { ...rowSelect, ...WRITTEN_COLUMNS };
/** `writtenSelect` plus whether the row's token can still write. */
const storedSelect = { ...writtenSelect, ...TOKEN_HOLDER_SELECT };

type StoredRow = PrismaTypes.MeasurementGetPayload<{
  select: typeof storedSelect;
}>;

export function errorVerdict(err: unknown): MeasurementReconciliationVerdict {
  if (err instanceof MeasurementReconciliationError) return err.verdict;
  const message = err instanceof Error ? err.message : String(err);
  const failure = writeFailureKind(err);
  const kind = failure === "other" ? {} : { kind: failure };
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return { status: "failed", error: { message, code: err.code, ...kind } };
  }
  return { status: "failed", error: { message, ...kind } };
}

async function lockAndReloadCandidates(
  tx: PrismaTypes.TransactionClient,
  desired: ExternalMeasurementWrite,
): Promise<StoredRow[]> {
  const where = {
    userId: desired.userId,
    OR: [
      {
        type: desired.type,
        source: desired.source,
        externalId: desired.externalId,
      },
      {
        type: desired.type,
        source: desired.source,
        measuredAt: desired.measuredAt,
        sleepStage: desired.sleepStage ?? null,
      },
    ],
  } satisfies PrismaTypes.MeasurementWhereInput;
  const candidates = await tx.measurement.findMany({
    where,
    select: rowSelect,
  });
  if (candidates.length > 0) {
    await tx.$queryRaw(
      Prisma.sql`
        SELECT "id"
        FROM "measurements"
        WHERE "id" IN (${Prisma.join(candidates.map((row) => row.id))})
        FOR UPDATE
      `,
    );
  }
  return tx.measurement.findMany({ where, select: storedSelect });
}

async function retireCollision(
  tx: PrismaTypes.TransactionClient,
  row: PrismaTypes.MeasurementGetPayload<{ select: typeof rowSelect }>,
  releaseExternalId = false,
): Promise<void> {
  let measuredAt = new Date(0);
  while (
    await tx.measurement.findFirst({
      where: {
        id: { not: row.id },
        userId: row.userId,
        type: row.type,
        source: row.source,
        measuredAt,
        sleepStage: row.sleepStage,
      },
      select: { id: true },
    })
  ) {
    measuredAt = new Date(measuredAt.getTime() + 1);
  }
  await tx.measurement.update({
    where: { id: row.id },
    data: {
      measuredAt,
      ...(releaseExternalId
        ? { externalId: `retired:${row.id}:${row.externalId}` }
        : {}),
      deletedAt: new Date(),
      syncVersion: { increment: 1 },
    },
    select: rowSelect,
  });
}

/**
 * Atomically reconcile the two full unique identities held by Measurement.
 *
 * The caller supplies an interactive Prisma transaction. A transaction-local
 * advisory lock serializes cooperative writers sharing either identity, and a
 * savepoint turns a non-benign database error into a structured `failed`
 * verdict without poisoning the caller's surrounding transaction.
 *
 * This is also the plausibility gate for every provider that reconciles rather
 * than writing Prisma directly. Gating HERE rather than at each caller is the
 * point: a provider added tomorrow inherits the refusal by construction, and
 * cannot land an impossible reading by forgetting a check it never knew about.
 */
export async function reconcileExternalMeasurement(
  tx: PrismaTypes.TransactionClient,
  desired: ExternalMeasurementWrite,
  options: MeasurementReconciliationOptions = {},
): Promise<MeasurementReconciliationVerdict> {
  const { excluded } = await withoutExcludedReadings(tx, [desired], readingOf);
  if (excluded.size > 0) return { status: "excluded" };
  return reconcileOne(tx, desired, options);
}

/** The identity an exclusion rule is matched against. */
function readingOf(desired: ExternalMeasurementWrite) {
  return {
    userId: desired.userId,
    source: desired.source ?? "MANUAL",
    type: desired.type,
    measuredAt: desired.measuredAt,
  };
}

async function reconcileOne(
  tx: PrismaTypes.TransactionClient,
  desired: ExternalMeasurementWrite,
  options: MeasurementReconciliationOptions,
): Promise<MeasurementReconciliationVerdict> {
  const exactMatch = exactMatchFor(options, desired);
  const rejection = classifyRangeRejection(desired.type, desired.value);
  if (rejection) {
    recordRangeRejections(
      desired.source ? String(desired.source).toLowerCase() : "external",
      [rejection],
    );
    return { status: "rejected_range", rejection };
  }

  await tx.$executeRawUnsafe(`SAVEPOINT ${SAVEPOINT}`);

  try {
    await lockMeasurementUser(tx, desired.userId);
    for (const key of lockKeys(desired)) {
      await tx.$queryRaw(
        Prisma.sql`
          SELECT 1::int AS "locked"
          FROM (
            SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))
          ) AS identity_lock
        `,
      );
    }

    const candidates = await lockAndReloadCandidates(tx, desired);

    const externalHit = candidates.find(
      (row) => row.externalId === desired.externalId,
    );
    const naturalHit = candidates.find((row) =>
      sameNaturalIdentity(row, desired),
    );

    // A live row another bridge wrote through its own token stays that
    // bridge's: no overwrite, no move, no retirement. Its natural or external
    // identity is taken, so the entry cannot land beside it either.
    const foreign = await foreignTokenRow(tx, desired, externalHit, naturalHit);
    if (foreign) {
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
      return { status: "duplicate", row: reconciledRow(foreign) };
    }

    if (!externalHit && !naturalHit) {
      const created = await tx.measurement.create({
        data: {
          ...desired,
          sleepStage: desired.sleepStage ?? null,
          deletedAt: null,
        },
        select: rowSelect,
      });
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
      return { status: "inserted", row: created };
    }

    let canonical = externalHit ?? naturalHit!;
    if (
      desired.aggregationProvenance != null &&
      externalHit &&
      naturalHit &&
      aggregationAuthority(naturalHit.aggregationProvenance) >
        aggregationAuthority(externalHit.aggregationProvenance)
    ) {
      canonical = naturalHit;
    }
    const redundant =
      externalHit && naturalHit && externalHit.id !== naturalHit.id
        ? canonical.id === externalHit.id
          ? naturalHit
          : externalHit
        : undefined;
    const exactExternalMatch = externalHit?.id === naturalHit?.id;
    // A refused entry clears the second row away only beside a live one: next
    // to a tombstone that row is the day's one figure.
    const cleared = canonical.deletedAt === null ? redundant : undefined;
    if (
      desired.aggregationProvenance != null &&
      aggregationAuthority(desired.aggregationProvenance) <
        aggregationAuthority(canonical.aggregationProvenance)
    ) {
      if (cleared) await retireCollision(tx, cleared, true);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
      return {
        status: "duplicate",
        row: reconciledRow(canonical),
        ...(cleared ? { retiredCollisionId: cleared.id } : {}),
      };
    }

    // An immutable sample whose external identity names a row deleted in
    // HealthLog stays deleted, whatever else matches: a late re-post never
    // brings it back. One the phone reported deleted in Apple Health is
    // written again below (`tombstone-repost.ts`). A provider re-score
    // (`update`) may revive a row the server's own housekeeping retired, but
    // never one the person deleted.
    if (
      (exactMatch === "duplicate" &&
        externalHit &&
        deletedInHealthLog(externalHit)) ||
      deletionKeepsOut(canonical, options.origin)
    ) {
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
      const kept = reconciledRow(
        deletionKeepsOut(canonical, options.origin) ? canonical : externalHit!,
      );
      return { status: "duplicate", row: kept, tombstoned: true };
    }

    // A newer `stats:` total stays, and so does a higher one the entry does
    // not name; an entry that states neither time nor total overwrites.
    const refused = refusedTotal(canonical, desired, options);
    if (refused) {
      if (cleared) await retireCollision(tx, cleared, true);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
      return {
        status: "duplicate",
        row: reconciledRow(canonical),
        ...refused,
        ...(cleared ? { retiredCollisionId: cleared.id } : {}),
      };
    }

    // An exact match the overwrite would leave as it is writes nothing.
    if (
      exactExternalMatch &&
      !redundant &&
      (exactMatch === "duplicate"
        ? canonical.deletedAt === null
        : measurementWriteUnchanged(
            canonical,
            keepingSampleDetail(canonical, desired),
          ))
    ) {
      const unchanged = exactMatch !== "duplicate";
      if (unchanged) {
        await confirmComputedAt(tx, desired.userId, [
          confirmation(canonical, desired),
        ]);
      }
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
      const kept = reconciledRow(canonical);
      return {
        status: "duplicate",
        row: kept,
        ...(unchanged && { unchanged }),
      };
    }

    if (redundant) {
      await retireCollision(tx, redundant);
    }

    const { userId: _ownerId, ...mutable } = keepingSampleDetail(
      canonical,
      desired,
    );
    void _ownerId;
    const updated = await tx.measurement.update({
      where: { id: canonical.id },
      data: {
        ...mutable,
        sleepStage: desired.sleepStage ?? null,
        deletedAt: null,
        appleHealthDeletedAt: null,
        deletedByPersonAt: null,
        replacedByDirectAt: null,
        syncVersion: { increment: 1 },
      },
      select: rowSelect,
    });
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    return {
      status: canonical.deletedAt === null ? "updated" : "resurrected",
      row: updated,
      dirtyIdentities: [
        { type: canonical.type, measuredAt: canonical.measuredAt },
        ...(redundant
          ? [{ type: redundant.type, measuredAt: redundant.measuredAt }]
          : []),
      ],
      ...(redundant ? { retiredCollisionId: redundant.id } : {}),
    };
  } catch (err) {
    try {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    } catch {
      // The original database error is the actionable failure verdict.
    }
    return errorVerdict(err);
  }
}

const SET_SAVEPOINT = "measurement_identity_set_write";

/** Whether no other entry of the transaction could be written either. */
function endsTheBatch(kind: WriteFailureKind | undefined): boolean {
  return kind === "busy" || kind === "unreachable";
}

function externalKey(row: {
  userId: string;
  type: Measurement["type"];
  source?: Measurement["source"];
  externalId: string | null;
}): string {
  return JSON.stringify([row.userId, row.type, row.source, row.externalId]);
}

function naturalKey(
  row: Pick<
    ExternalMeasurementWrite,
    "userId" | "type" | "source" | "measuredAt" | "sleepStage"
  >,
): string {
  return JSON.stringify([
    row.userId,
    row.type,
    row.source,
    row.measuredAt.getTime(),
    row.sleepStage ?? null,
  ]);
}

/**
 * The stored rows at the entries' instants, by natural key, for the entries
 * whose external id no row holds: the same reading under another id, as an
 * Apple Health export stored it before the phone sent it (#2174).
 *
 * A row whose own external id another entry of the batch names is left out.
 * Which of the two entries gets it depends on their order, so both go
 * through the reconciler.
 */
async function readRowsAtInstants(
  tx: PrismaTypes.TransactionClient,
  userId: string,
  entries: readonly Entry[],
  batchExternalKeys: ReadonlySet<string>,
) {
  if (entries.length === 0) return new Map<string, never>();
  const rows = await tx.measurement.findMany({
    where: {
      userId,
      type: { in: [...new Set(entries.map((e) => e.desired.type))] },
      source: { in: [...new Set(entries.map((e) => e.desired.source!))] },
      measuredAt: { in: entries.map((e) => e.desired.measuredAt) },
    },
    select: writtenSelect,
  });
  return new Map(
    rows
      .filter((row) => !batchExternalKeys.has(externalKey(row)))
      .map((row) => [naturalKey(row), row]),
  );
}

type Entry = { desired: ExternalMeasurementWrite; index: number };

/** An entry its row already holds, for `confirmComputedAt`. */
const confirmation = (
  row: Pick<Measurement, "id" | "value" | "statsComputedAt">,
  desired: ExternalMeasurementWrite,
): ConfirmedTotal => ({
  id: row.id,
  value: row.value,
  stored: row.statsComputedAt,
  sent: desired.statsComputedAt,
});

/**
 * Why the stored total stays, as the verdict says it: it was computed later
 * than the entry's, or it is live, higher, and not named by the entry.
 */
function refusedTotal(
  stored: Pick<Measurement, "deletedAt" | "value" | "statsComputedAt">,
  desired: ExternalMeasurementWrite,
  options: MeasurementReconciliationOptions,
): { stale: true } | { lower: true } | null {
  if (isStaleStatsWrite(stored, desired)) return { stale: true };
  const replaces = options.replaces?.(desired);
  return stored.deletedAt === null &&
    isLowerThanStored(stored.value, desired.value, replaces)
    ? { lower: true }
    : null;
}

/**
 * Run `write` under a savepoint and hand back its verdicts, or none when it
 * failed: the savepoint is rolled back and the entries go through the
 * reconciler, which turns a real fault into its `failed` verdict. A database
 * that is busy or gone ends the batch instead: each entry would wait as long
 * again.
 */
async function underSavepoint(
  tx: PrismaTypes.TransactionClient,
  write: () => Promise<Array<[number, MeasurementReconciliationVerdict]>>,
): Promise<Array<[number, MeasurementReconciliationVerdict]>> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${SET_SAVEPOINT}`);
  try {
    const out = await write();
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SET_SAVEPOINT}`);
    return out;
  } catch (err) {
    if (endsTheBatch(writeFailureKind(err))) throw err;
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${SET_SAVEPOINT}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SET_SAVEPOINT}`);
    return [];
  }
}

/** The fields the set insert writes; an entry carrying any other goes one by one. */
const SET_INSERT_FIELDS = new Set<string>([
  "userId",
  "type",
  "value",
  "valueMin",
  "valueMax",
  "unit",
  "source",
  "measuredAt",
  "externalId",
  "externalSourceVersion",
  "aggregationProvenance",
  "glucoseContext",
  "sleepStage",
  "rhythmClassification",
  "deviceType",
  "recordingMethod",
  "timeZone",
  "notesEncrypted",
  "statsComputedAt",
]);

function setInsertable(desired: ExternalMeasurementWrite): boolean {
  return Object.entries(desired).every(
    ([field, value]) => value === undefined || SET_INSERT_FIELDS.has(field),
  );
}

/**
 * Insert the entries no row holds an identity of, through the bulk insert the
 * imports use (one statement shape, a hundred rows a statement), and match
 * what landed back to its entry by `(type, externalId)` within one account
 * and source.
 */
async function insertFresh(
  tx: PrismaTypes.TransactionClient,
  entries: readonly Entry[],
): Promise<Array<[number, MeasurementReconciliationVerdict]>> {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.desired.userId, entry.desired.source]);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const landed: Array<[number, MeasurementReconciliationVerdict]> = [];
  for (const group of groups.values()) {
    const byKey = new Map(
      group.map((e) => [
        JSON.stringify([e.desired.type, e.desired.externalId]),
        e.index,
      ]),
    );
    const rows = await insertNewMeasurementRows(
      tx,
      group.map(({ desired }) => ({
        ...desired,
        source: desired.source!,
        externalSourceVersion: desired.externalSourceVersion ?? null,
        sleepStage: desired.sleepStage ?? null,
        deviceType: desired.deviceType ?? null,
        timeZone: desired.timeZone ?? null,
        notesEncrypted: desired.notesEncrypted ?? null,
        recordingMethod: desired.recordingMethod ?? null,
        statsComputedAt:
          desired.statsComputedAt instanceof Date
            ? desired.statsComputedAt
            : null,
      })),
      // `reconcileExternalMeasurements` dropped the excluded readings.
      { exclusionsApplied: true },
    );
    for (const row of rows) {
      const index = byKey.get(JSON.stringify([row.type, row.externalId]));
      if (index !== undefined)
        landed.push([index, { status: "inserted", row }]);
    }
  }
  return landed;
}

/**
 * Settle the entries one stored row answers: the row holding both of their
 * identities, or the row at their instant when no row holds their external
 * id, which then takes it over. Two reads and the set overwrite for all of
 * them (or each one's duplicate verdict). The overwrite repeats the identity
 * the row was read under, so a row that changed since the read is left alone
 * and its entry goes through the reconciler.
 */
async function settleStoredMatches(
  tx: PrismaTypes.TransactionClient,
  entries: readonly Entry[],
  options: MeasurementReconciliationOptions,
  batchExternalKeys: ReadonlySet<string>,
): Promise<Array<[number, MeasurementReconciliationVerdict]>> {
  const settled: Array<[number, MeasurementReconciliationVerdict]> = [];
  const writes: Array<[number, MeasurementReconciliationVerdict, string]> = [];
  const overwrites: MeasurementOverwrite[] = [];
  const byUser = new Map<string, Entry[]>();
  for (const entry of entries) {
    const list = byUser.get(entry.desired.userId) ?? [];
    list.push(entry);
    byUser.set(entry.desired.userId, list);
  }
  for (const [userId, list] of byUser) {
    const held = new Map(
      (
        await tx.measurement.findMany({
          where: {
            userId,
            externalId: {
              in: [...new Set(list.map((e) => e.desired.externalId))],
            },
          },
          select: writtenSelect,
        })
      ).map((row) => [externalKey(row), row]),
    );
    const atInstant = await readRowsAtInstants(
      tx,
      userId,
      list.filter((e) => !held.has(externalKey(e.desired))),
      batchExternalKeys,
    );
    const confirmed: ConfirmedTotal[] = [];
    for (const { desired, index } of list) {
      const byExternalId = held.get(externalKey(desired));
      const row = byExternalId ?? atInstant.get(naturalKey(desired));
      if (!row || !sameNaturalIdentity(row, desired)) continue;
      // Another bridge's row (its token not read here, so taken as live)
      // goes through the reconciler, which decides with the token.
      if (heldByAnotherToken(row, desired)) continue;
      const reconciled = reconciledRow(row);
      // The no-write answers: a weaker aggregate, a newer `stats:` total, a
      // row whose deletion stands, and for a row holding both identities a
      // caller that keeps the stored row (unless deleted in Apple Health) or
      // a no-op.
      const keeps =
        (byExternalId !== undefined &&
          exactMatchFor(options, desired) === "duplicate" &&
          (row.deletedAt === null || deletedInHealthLog(row))) ||
        deletionKeepsOut(row, options.origin);
      const refused = refusedTotal(row, desired, options);
      const weaker =
        desired.aggregationProvenance != null &&
        aggregationAuthority(desired.aggregationProvenance) <
          aggregationAuthority(row.aggregationProvenance);
      const write = keepingSampleDetail(row, desired);
      const unchanged =
        byExternalId !== undefined &&
        !weaker &&
        !refused &&
        !keeps &&
        measurementWriteUnchanged(row, write);
      if (unchanged) confirmed.push(confirmation(row, desired));
      if (weaker || refused || keeps || unchanged) {
        settled.push([
          index,
          {
            status: "duplicate",
            row: reconciled,
            ...(keeps && row.deletedAt !== null ? { tombstoned: true } : {}),
            ...(refused && !keeps ? refused : {}),
            ...(unchanged && { unchanged }),
          },
        ]);
        continue;
      }
      const { userId: _ownerId, ...mutable } = write;
      void _ownerId;
      const set = { ...mutable, sleepStage: desired.sleepStage ?? null };
      // A newer total landing since the read leaves the row alone; the entry
      // then goes through the reconciler, which answers `stale`.
      const computedAt = desired.statsComputedAt;
      overwrites.push({
        id: row.id,
        userId,
        wasDeleted: row.deletedAt !== null,
        computedAt: computedAt instanceof Date ? computedAt : null,
        heldExternalId: row.externalId,
        set: set as MeasurementOverwrite["set"],
      });
      writes.push([
        index,
        {
          status: row.deletedAt === null ? "updated" : "resurrected",
          row: { ...reconciled, externalId: desired.externalId },
          dirtyIdentities: [{ type: row.type, measuredAt: row.measuredAt }],
        },
        row.id,
      ]);
    }
    await confirmComputedAt(tx, userId, confirmed);
  }
  // A statement per hundred rows, not per row (#2174).
  const written = await overwriteMeasurementRows(tx, overwrites);
  return [
    ...settled,
    ...writes.flatMap(([i, verdict, id]) =>
      written.has(id) ? [[i, verdict] as [number, typeof verdict]] : [],
    ),
  ];
}

/**
 * `reconcileExternalMeasurement` over a batch, with the verdict each entry
 * would have got on its own, in input order, inside the caller's transaction.
 *
 * The reconciler costs about eight statements per reading (savepoint, three
 * advisory locks, two candidate reads, the write, the release), and its
 * candidate read is planned from statistics: for an account the statistics
 * do not know yet (none at all, or gathered before its rows arrived) the
 * planner expects one row and walks the account's whole `(user_id, source)`
 * or `(user_id)` index range on every call. A history written one reading at
 * a time was therefore quadratic in its length, on the first backfill and on
 * every re-read of it.
 *
 * An entry that shares neither identity with another entry of the batch, and
 * that the plausibility gate admits, is settled in sets instead:
 *
 *   - The reconciler inserts exactly when no row, live or tombstoned, holds
 *     the entry's external identity `(type, source, externalId)` or its
 *     natural one `(type, measuredAt, source, sleepStage)`. Both are full
 *     unique indexes (the natural one NULLS NOT DISTINCT), so
 *     `INSERT … ON CONFLICT DO NOTHING` inserts exactly those rows, finding
 *     the conflicts through the indexes themselves rather than a planned
 *     read, and skips every other.
 *   - A skipped entry whose external identity is held by a row that also
 *     holds its natural identity is the reconciler's plain overwrite (or its
 *     duplicate, under `exactExternalMatch: "duplicate"`); one read finds
 *     those rows for the whole batch.
 *   - A skipped entry whose external identity no row holds meets a row at its
 *     instant under another id; the overwrite gives that row the entry's id,
 *     as the reconciler does. A second read finds those rows.
 *
 * Everything else (an identity shared within the batch, the two identities
 * held by two rows, a refused value)
 * goes through the reconciler afterwards, in input order. An entry that
 * shares no identity with another cannot be affected by another entry's
 * reconcile, so settling it first changes nothing. The per-account lock
 * every reconciler takes first is taken here first, so the set writes
 * serialise with other writers as another reconciler would.
 *
 * A database that is busy or gone (`writeFailureKind`) throws rather than answering: the
 * caller's transaction ends, and no entry after it waits for the same lock.
 */
export async function reconcileExternalMeasurements(
  tx: PrismaTypes.TransactionClient,
  batch: readonly ExternalMeasurementWrite[],
  options: MeasurementReconciliationOptions = {},
): Promise<MeasurementReconciliationVerdict[]> {
  // A reading the person keeps out of the integration's sync is answered
  // `excluded` and never reaches the write below.
  const { kept, excluded } = await withoutExcludedReadings(
    tx,
    batch,
    readingOf,
  );
  if (excluded.size === 0) return reconcileBatch(tx, batch, options);
  const keptVerdicts = await reconcileBatch(tx, kept, options);
  let next = 0;
  return batch.map((_, index) =>
    excluded.has(index) ? { status: "excluded" } : keptVerdicts[next++]!,
  );
}

async function reconcileBatch(
  tx: PrismaTypes.TransactionClient,
  batch: readonly ExternalMeasurementWrite[],
  options: MeasurementReconciliationOptions,
): Promise<MeasurementReconciliationVerdict[]> {
  const verdicts: Array<MeasurementReconciliationVerdict | undefined> =
    new Array(batch.length);
  const settle = (done: Array<[number, MeasurementReconciliationVerdict]>) => {
    for (const [index, verdict] of done) verdicts[index] = verdict;
  };

  const seen = new Map<string, number>();
  for (const desired of batch) {
    for (const key of [externalKey(desired), naturalKey(desired)]) {
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  const alone: Entry[] = batch
    .map((desired, index) => ({ desired, index }))
    .filter(
      ({ desired }) =>
        seen.get(externalKey(desired)) === 1 &&
        seen.get(naturalKey(desired)) === 1 &&
        // Without a source the insert would take the column default.
        desired.source !== undefined &&
        setInsertable(desired) &&
        classifyRangeRejection(desired.type, desired.value) === null,
    );

  if (alone.length > 0) {
    for (const userId of new Set(alone.map((e) => e.desired.userId))) {
      await lockMeasurementUser(tx, userId);
    }
    settle(await underSavepoint(tx, () => insertFresh(tx, alone)));
    const skipped = alone.filter((e) => verdicts[e.index] === undefined);
    if (skipped.length > 0) {
      settle(
        await underSavepoint(tx, () =>
          settleStoredMatches(
            tx,
            skipped,
            options,
            new Set(batch.map(externalKey)),
          ),
        ),
      );
    }
  }

  for (let index = 0; index < batch.length; index++) {
    const verdict = (verdicts[index] ??= await reconcileOne(
      tx,
      batch[index]!,
      options,
    ));
    if (verdict.status === "failed" && endsTheBatch(verdict.error.kind)) {
      throw new MeasurementReconciliationError(verdict);
    }
  }
  return verdicts as MeasurementReconciliationVerdict[];
}
