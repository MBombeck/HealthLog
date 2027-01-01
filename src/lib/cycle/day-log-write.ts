/**
 * Cycle day-log write helper — the shared upsert behind the single POST,
 * the PATCH, and the bulk drain (ios-contract §2.A / §2.B).
 *
 * UPSERT key: `(userId, source, externalId)` when `externalId` is present
 * (the NULL-distinct cross-device dedup key, like MoodEntry), else the
 * canonical `(userId, date)` key. `note` → `notesEncrypted` (AES-256-GCM).
 *
 * Sensitive-category encryption: when the resolved profile flag is ON the
 * five intent-revealing fields (sexualActivity, protectedSex,
 * pregnancyTest, progesteroneTest, contraceptive) are encrypted into the
 * single `sensitiveEncrypted` JSON envelope and the plaintext columns are
 * NULLed — they then drop out of the rollup / correlation tier (the trade
 * for at-rest secrecy). When OFF the plaintext columns are written as
 * before and the envelope is NULL.
 *
 * Partial merge: a re-post that omits a field never nulls a previously
 * stored value — the UPDATE branch only overwrites the fields actually
 * present in the input. A tombstoned day written again is the exception: it
 * starts from empty fields and no symptoms (iOS #191).
 *
 * Symptom links are source-aware: an import's write replaces only the links
 * it wrote, a hand-made one the day's whole set (`replaceSymptomLinks` in
 * `./day-log-links.ts`).
 *
 * One row per date: an externalId the day does not carry yet, on a date that
 * already has a row, adopts that row and merges into it (probed up front, so
 * the merge keeps the fields the write leaves out). A create that still
 * collides on `(userId, date)` in a race (Prisma P2002) is run once more and
 * adopts the row it then finds.
 *
 * Returns the upserted row id + whether a row already existed (so the
 * caller can map `inserted`/`updated`/`duplicate`) plus whether any field
 * actually changed on a re-post (drives the bulk `updated` vs `duplicate`
 * distinction).
 */
import { encrypt, decrypt } from "@/lib/crypto";
import {
  leaveDay,
  shareOfSample,
  writeMarks,
} from "@/lib/cycle/apple-health-day";
import { sampleMark, type DayField } from "@/lib/cycle/apple-health-marks";
import { getOrCreateCycleProfile } from "@/lib/cycle/profile";
import { ensureCycleForBleedingDay } from "@/lib/cycle/cycle-boundaries";
import {
  claimChangedDay,
  readDayWithLinks,
  replaceSymptomLinks,
} from "@/lib/cycle/day-log-links";
import {
  cycleDataStillStands,
  type DeletionMark,
} from "@/lib/cycle/deletion-guard";
import { deletedInHealthLog } from "@/lib/sync/tombstone-repost";
import { withUserRowLock } from "@/lib/user-row-lock";
import type { CycleDayLogInput } from "@/lib/validations/cycle";
import type {
  CervicalMucus,
  CervixFirmness,
  CervixOpening,
  CervixPosition,
  ContraceptiveKind,
  FlowLevel,
  HomeTestResult,
  MeasurementSource,
  OvulationTest,
  Prisma,
} from "@/generated/prisma/client";

/**
 * A day-log as the write helper takes it. The client surfaces parse
 * `CycleDayLogInput`, whose `source` is the closed client set (manual or
 * Apple Health); the Health Connect export import is server-side and writes
 * its own provenance, which no client may claim.
 */
export type CycleDayLogWriteEntry = Omit<CycleDayLogInput, "source"> & {
  source: CycleDayLogInput["source"] | "HEALTH_CONNECT";
};

/** A write that reached the day's row. */
interface StoredDayLogWrite {
  id: string;
  existed: boolean;
  /** A pre-existing row whose persisted fields differ from the re-post. */
  changed: boolean;
  refused?: undefined;
}

/**
 * Nothing was written: the re-post names a day the person deleted in HealthLog
 * (`refuseDeletedInHealthLog`, `refuseDayDeletedInHealthLog`), or all cycle
 * data was deleted meanwhile (`deletionMark`), which leaves no row to name.
 */
interface RefusedDayLogWrite {
  id: string | null;
  existed: boolean;
  changed: false;
  refused: true;
}

export type DayLogWriteResult = StoredDayLogWrite | RefusedDayLogWrite;

/** The five intent-revealing fields the encryption envelope carries. */
interface SensitiveFields {
  sexualActivity: boolean;
  protectedSex: boolean | null;
  pregnancyTest: HomeTestResult | null;
  progesteroneTest: HomeTestResult | null;
  contraceptive: ContraceptiveKind | null;
}

/**
 * Decrypt the sensitive envelope fail-soft. Returns `{ ok: true, values }` on a
 * clean decrypt, `{ ok: false }` when an envelope is present but undecryptable
 * (rotation gap, GCM corruption). The caller MUST treat `ok: false` as
 * "do not re-write this column" — never as "the field is empty".
 */
function decryptSensitive(
  envelope: string,
): { ok: true; values: Partial<SensitiveFields> } | { ok: false } {
  try {
    return {
      ok: true,
      values: JSON.parse(decrypt(envelope)) as Partial<SensitiveFields>,
    };
  } catch {
    return { ok: false };
  }
}

/** Decrypt a note fail-soft (null on missing / undecryptable). */
function decryptNoteSoft(notesEncrypted: string | null): string | null {
  if (!notesEncrypted) return null;
  try {
    return decrypt(notesEncrypted);
  } catch {
    return null;
  }
}

type ExistingRow = {
  id: string;
  source: MeasurementSource;
  date: string;
  flow: FlowLevel | null;
  intermenstrualBleeding: boolean;
  basalBodyTempC: number | null;
  temperatureExcluded: boolean;
  ovulationTest: OvulationTest | null;
  cervicalMucus: CervicalMucus | null;
  cervixPosition: CervixPosition | null;
  cervixFirmness: CervixFirmness | null;
  cervixOpening: CervixOpening | null;
  sexualActivity: boolean;
  protectedSex: boolean | null;
  pregnancyTest: HomeTestResult | null;
  progesteroneTest: HomeTestResult | null;
  contraceptive: ContraceptiveKind | null;
  sensitiveEncrypted: string | null;
  notesEncrypted: string | null;
  deletedAt: Date | null;
  appleHealthDeletedAt: Date | null;
  hcRecordRefs: string[];
};

const EXISTING_SELECT = {
  id: true,
  source: true,
  date: true,
  flow: true,
  intermenstrualBleeding: true,
  basalBodyTempC: true,
  temperatureExcluded: true,
  ovulationTest: true,
  cervicalMucus: true,
  cervixPosition: true,
  cervixFirmness: true,
  cervixOpening: true,
  sexualActivity: true,
  protectedSex: true,
  pregnancyTest: true,
  progesteroneTest: true,
  contraceptive: true,
  sensitiveEncrypted: true,
  notesEncrypted: true,
  deletedAt: true,
  appleHealthDeletedAt: true,
  hcRecordRefs: true,
} as const;

/**
 * Upsert one cycle day-log. `tz` anchors the date string. When
 * `cycleId` is supplied the row is attributed to that cycle span.
 *
 * `encryptSensitiveFlag` lets a batch caller (bulk drain / Apple-Health import
 * flush) resolve the invariant `sensitiveCategoryEncryption` flag ONCE and
 * thread it in, instead of this helper re-reading the profile per row (a
 * per-day round-trip on a multi-year import — QA M-3). The single POST/PATCH
 * paths omit it and keep the lazy read.
 */
export async function upsertCycleDayLog(
  userId: string,
  entry: CycleDayLogWriteEntry,
  tz: string | null,
  cycleId: string | null = null,
  encryptSensitiveFlag?: boolean,
  options: {
    /**
     * The bulk drain's rule for an Apple Health re-post of a day deleted in
     * HealthLog: refuse it (`tombstone-repost.ts`). A write the person makes
     * here revives the day either way.
     */
    refuseDeletedInHealthLog?: boolean;
    /**
     * Health Connect's rule: a day the person deleted in HealthLog is
     * refused whichever record names it, an adopted one included, since a
     * period record is sent again on every extension and a flow record and
     * a period can name the same day. A day the Health Connect sync deleted
     * itself (`delete-health-connect.ts`) is not refused.
     */
    refuseDayDeletedInHealthLog?: boolean;
    /**
     * For a caller that writes many days: the account's deletion mark
     * (`cycleDeletionMark`) as it stood before the first one. Once the person
     * has deleted all cycle data since, the rest is refused.
     */
    deletionMark?: DeletionMark;
    /** What the person states with this write (`claimChangedDay`). */
    said?: readonly DayField[];
  } = {},
): Promise<DayLogWriteResult> {
  // Resolve the sensitive-category encryption flag once per write (or reuse the
  // flag the batch caller already resolved).
  const encryptSensitive =
    encryptSensitiveFlag ??
    (await getOrCreateCycleProfile(userId)).sensitiveCategoryEncryption;

  // Reads, merge and writes under the account's row lock: "delete all cycle
  // data" takes the same one, so a day it removed is never merged back.
  const { deletionMark } = options;
  const write = () =>
    withUserRowLock(userId, async (tx): Promise<DayLogWriteResult> => {
      if (
        deletionMark !== undefined &&
        !(await cycleDataStillStands(tx, userId, deletionMark))
      ) {
        return { id: null, existed: false, changed: false, refused: true };
      }
      return upsertLockedDay(
        tx,
        { userId, entry, tz, cycleId, encryptSensitive },
        options,
      );
    });
  try {
    return await write();
  } catch (err: unknown) {
    // The day appeared between the probe and the write, by a writer that does
    // not take the lock. The second pass finds it and adopts it; a collision
    // that is still there is the caller's to answer.
    if (isUniqueViolation(err) && entry.externalId) return write();
    throw err;
  }
}

/** One day's write, inside the transaction that holds the account's row. */
async function upsertLockedDay(
  db: Prisma.TransactionClient,
  target: Pick<
    WriteArgs,
    "userId" | "entry" | "tz" | "cycleId" | "encryptSensitive"
  >,
  options: {
    refuseDeletedInHealthLog?: boolean;
    refuseDayDeletedInHealthLog?: boolean;
    said?: readonly DayField[];
  },
): Promise<DayLogWriteResult> {
  const { userId } = target;
  const source = target.entry.source;
  // What Apple Health may write of its sample (`apple-health-day.ts`).
  let entry = target.entry;
  const where: Prisma.CycleDayLogWhereUniqueInput = entry.externalId
    ? {
        userId_source_externalId: {
          userId,
          source,
          externalId: entry.externalId,
        },
      }
    : { userId_date: { userId, date: entry.date } };

  // Probe so the caller can distinguish inserted / updated / duplicate
  // and (for an externalId re-post) detect whether a field changed.
  let existing = (await db.cycleDayLog.findUnique({
    where,
    select: EXISTING_SELECT,
  })) as ExistingRow | null;

  // A day the person took over no longer carries the externalId, so a sample
  // that reached it before is found by its mark.
  if (!existing && source === "APPLE_HEALTH" && entry.externalId) {
    existing = (await db.cycleDayLog.findFirst({
      where: { userId, hcRecordRefs: { has: sampleMark(entry.externalId) } },
      select: EXISTING_SELECT,
    })) as ExistingRow | null;
  }
  // Whether the sample has been on this day before, by either.
  const named = existing !== null;

  // An externalId the day does not carry yet, on a date that already has a
  // row: that row is the day, and the write merges into it like any other
  // update, so the fields the write leaves out keep their values. Probing it
  // here, rather than only after the create collides, is what keeps a
  // symptoms-only Apple Health write from blanking the flow and note the
  // person logged by hand that day.
  let adopt = false;
  // The sample moved to another day (a time zone, midnight): what it brought
  // leaves the day it was on, and it is new on the other one.
  const moved =
    existing !== null &&
    source === "APPLE_HEALTH" &&
    existing.date !== entry.date &&
    !(options.refuseDeletedInHealthLog && deletedInHealthLog(existing));
  if (existing && moved && entry.externalId) {
    await leaveDay(db, existing, entry.externalId);
    existing = null;
  }
  if (!existing && entry.externalId) {
    existing = (await db.cycleDayLog.findUnique({
      where: { userId_date: { userId, date: entry.date } },
      select: EXISTING_SELECT,
    })) as ExistingRow | null;
    adopt = existing !== null;
  }

  // A re-post of a day the person deleted in HealthLog stays out: the day
  // was deleted by its owner, not by the source. For Apple Health only the
  // day the externalId itself names counts, not a day adopted by its date;
  // for Health Connect the day counts, whichever record names it.
  const refuse =
    (options.refuseDeletedInHealthLog === true &&
      source === "APPLE_HEALTH" &&
      named &&
      !moved) ||
    options.refuseDayDeletedInHealthLog === true;
  if (refuse && existing !== null && deletedInHealthLog(existing)) {
    return { id: existing.id, existed: true, changed: false, refused: true };
  }

  // A deleted day written again starts from empty fields: the deleted day's
  // values, note and symptoms do not come back (iOS #191). The row is
  // reused, so its identity and sync history stay, but nothing it held is
  // merged into the new write. In the bulk drain that is a day the phone
  // reported deleted in Apple Health; everywhere else, the person writing
  // the day again.
  const revived = existing !== null && existing.deletedAt !== null;

  // The person's own write to a day a phone wrote to: the day as it read
  // before decides afterwards whether it is theirs now.
  const before =
    source === "MANUAL" &&
    existing &&
    (existing.source === "HEALTH_CONNECT" ||
      existing.source === "APPLE_HEALTH" ||
      (existing.hcRecordRefs ?? []).length > 0)
      ? await readDayWithLinks(existing.id, db)
      : null;

  // Apple Health's write to a day that stands: what the person entered stays,
  // and a day that is theirs stays theirs.
  let marks = source === "APPLE_HEALTH" && entry.externalId !== undefined;
  if (source === "APPLE_HEALTH" && existing && !revived) {
    const share = await shareOfSample(db, existing.id, {
      ...entry,
      source,
    });
    entry = share.entry;
    marks &&= share.marks;
    existing = { ...existing, source: share.day.source };
    adopt =
      existing.source !== "MANUAL" &&
      entry.externalId !== undefined &&
      share.day.externalId !== entry.externalId;
  }

  const result = await writeDayLog(db, {
    ...target,
    entry,
    source,
    where: existing ? { id: existing.id } : where,
    existing,
    base: revived ? null : existing,
    adopt,
  });

  // A revived day starts without the deleted day's links, whichever write
  // made them. Supplied symptoms replace the set, absent ones leave it.
  if (revived) {
    await db.cycleSymptomLink.deleteMany({
      where: { dayLogId: result.id },
    });
  }
  if (entry.symptoms !== undefined) {
    await replaceSymptomLinks(userId, result.id, entry.symptoms, source, db);
  }
  await writeMarks(db, result.id, {
    refs: existing?.hcRecordRefs ?? [],
    revived,
    sample: marks && entry.externalId ? { id: entry.externalId, entry } : null,
  });
  if (before) await claimChangedDay(before, db, options.said);

  return result;
}

interface WriteArgs {
  userId: string;
  entry: CycleDayLogWriteEntry;
  tz: string | null;
  cycleId: string | null;
  source: CycleDayLogWriteEntry["source"];
  where: Prisma.CycleDayLogWhereUniqueInput;
  existing: ExistingRow | null;
  /** What the write merges into: `existing`, or null for a revived day. */
  base: ExistingRow | null;
  encryptSensitive: boolean;
  /**
   * The externalId names no row yet but the day has one (another source's,
   * or a hand-made one): that row is written in place and takes the
   * externalId, one canonical row per date.
   */
  adopt: boolean;
}

async function writeDayLog(
  db: Prisma.TransactionClient,
  args: WriteArgs,
): Promise<StoredDayLogWrite> {
  const {
    userId,
    entry,
    tz,
    cycleId,
    source,
    where,
    existing,
    base,
    encryptSensitive,
    adopt,
  } = args;

  // Decrypt the existing note (fail-soft) for the change/duplicate split —
  // re-encrypting the same plaintext yields a different ciphertext (random
  // GCM IV), so a ciphertext compare would always read "changed". This is a
  // DISPLAY-ONLY read (a `null` here only affects the change flag, never the
  // written column — see the note-write below), so soft-decrypt is safe.
  const existingNote = decryptNoteSoft(base?.notesEncrypted ?? null);

  // The resolved plaintext sensitive values for THIS write, after partial
  // merge against what's already stored (decrypted from the envelope when
  // the stored row was encrypted). `storedDecryptable` is false when the
  // existing envelope could not be decrypted — in that case the merged
  // values are DEFAULTS, not the real stored data, so they must never be
  // re-encrypted back over the column (that would wipe the envelope).
  const merged = base
    ? mergeStoredSensitive(base)
    : {
        values: {
          sexualActivity: false,
          protectedSex: null,
          pregnancyTest: null,
          progesteroneTest: null,
          contraceptive: null,
        },
        decryptable: true,
      };
  const storedSensitive: SensitiveFields = merged.values;
  const storedSensitiveDecryptable = merged.decryptable;

  const resolvedSensitive: SensitiveFields = {
    sexualActivity:
      entry.sexualActivity !== undefined
        ? entry.sexualActivity
        : storedSensitive.sexualActivity,
    protectedSex:
      entry.protectedSex !== undefined
        ? (entry.protectedSex ?? null)
        : storedSensitive.protectedSex,
    pregnancyTest:
      entry.pregnancyTest !== undefined
        ? (entry.pregnancyTest ?? null)
        : storedSensitive.pregnancyTest,
    progesteroneTest:
      entry.progesteroneTest !== undefined
        ? (entry.progesteroneTest ?? null)
        : storedSensitive.progesteroneTest,
    contraceptive:
      entry.contraceptive !== undefined
        ? (entry.contraceptive ?? null)
        : storedSensitive.contraceptive,
  };

  // Note resolution with partial merge. When `note` is supplied, encrypt it
  // (an explicit empty/null clears the column). When `note` is OMITTED, the
  // existing ciphertext is preserved VERBATIM — never decrypt→re-encrypt, and
  // never collapse an undecryptable existing value to null. A soft-decrypt that
  // returns null on an undecryptable column (rotation gap, GCM corruption) must
  // not be allowed to permanently wipe the stored note when an unrelated field
  // is the only thing being edited (mirrors the v1.18.1 53-column rotation fix:
  // a write path never re-writes an `*Encrypted` column from a soft-decrypt
  // result).
  const notesEncrypted: string | null =
    entry.note !== undefined
      ? entry.note
        ? encrypt(entry.note)
        : null
      : (base?.notesEncrypted ?? null);

  // Note change detection for the `changed`/`duplicate` split. An omitted
  // `note` preserves the column verbatim, so it can never count as a change.
  // A supplied `note` is compared against the soft-decrypted existing value
  // (display-only) — a ciphertext compare would always read "changed" (random
  // GCM IV).
  const incomingNote = entry.note !== undefined ? (entry.note ?? null) : null;
  const noteChanged = entry.note !== undefined && incomingNote !== existingNote;

  // Non-sensitive fields, partial-merged against the stored row.
  const flow =
    entry.flow !== undefined ? (entry.flow ?? null) : (base?.flow ?? null);
  const intermenstrualBleeding =
    entry.intermenstrualBleeding !== undefined
      ? entry.intermenstrualBleeding
      : (base?.intermenstrualBleeding ?? false);
  const basalBodyTempC =
    entry.basalBodyTempC !== undefined
      ? (entry.basalBodyTempC ?? null)
      : (base?.basalBodyTempC ?? null);
  const temperatureExcluded =
    entry.temperatureExcluded !== undefined
      ? entry.temperatureExcluded
      : (base?.temperatureExcluded ?? false);
  const ovulationTest =
    entry.ovulationTest !== undefined
      ? (entry.ovulationTest ?? null)
      : (base?.ovulationTest ?? null);
  const cervicalMucus =
    entry.cervicalMucus !== undefined
      ? (entry.cervicalMucus ?? null)
      : (base?.cervicalMucus ?? null);
  const cervixPosition =
    entry.cervixPosition !== undefined
      ? (entry.cervixPosition ?? null)
      : (base?.cervixPosition ?? null);
  const cervixFirmness =
    entry.cervixFirmness !== undefined
      ? (entry.cervixFirmness ?? null)
      : (base?.cervixFirmness ?? null);
  const cervixOpening =
    entry.cervixOpening !== undefined
      ? (entry.cervixOpening ?? null)
      : (base?.cervixOpening ?? null);

  // A first bleeding day opens the cycle it belongs to. Cycle rows used to
  // come only from the one-tap period boundary, so a person who logged every
  // period as flow had a module that held none had ever happened — no lengths,
  // no forecast, an empty chart. This is the one shared seam behind the single
  // capture, the bulk drain, the Apple Health fold and the boundary itself, so
  // all four infer a start the same way (the boundary's own write lands on a
  // date that already has a cycle, which the detector declines). The day is
  // then attributed to the cycle it just opened rather than the one before it.
  const openedCycleId = await ensureCycleForBleedingDay(
    userId,
    entry.date,
    tz,
    {
      flow,
      intermenstrualBleeding,
    },
    db,
  );
  const attributedCycleId = openedCycleId ?? cycleId;

  // Was any of the five sensitive fields actually supplied in THIS update?
  // Used to decide whether an undecryptable existing envelope may be preserved
  // verbatim (an unrelated-field edit) or must be rewritten (the user is
  // explicitly setting sensitive data).
  const sensitiveFieldSupplied =
    entry.sexualActivity !== undefined ||
    entry.protectedSex !== undefined ||
    entry.pregnancyTest !== undefined ||
    entry.progesteroneTest !== undefined ||
    entry.contraceptive !== undefined;

  // Split the sensitive fields between plaintext columns and the envelope
  // depending on the flag. When encrypting, the plaintext columns are NULL
  // (drop out of rollup/correlation) and the envelope carries the JSON.
  //
  // Data-loss guard: when the stored envelope could NOT be decrypted, the
  // merged `resolvedSensitive` carries DEFAULTS, not the real stored values.
  // Re-encrypting them over the column would permanently wipe the user's
  // sensitive data on an edit of an unrelated field. So when encrypting, the
  // existing envelope is undecryptable, and no sensitive field is supplied in
  // this update, preserve the existing ciphertext VERBATIM (mirrors the
  // v1.18.1 53-column rotation fix). An explicit sensitive-field write still
  // re-encrypts the user's intent.
  const preserveExistingEnvelope =
    encryptSensitive && !storedSensitiveDecryptable && !sensitiveFieldSupplied;
  const sensitiveEncrypted = encryptSensitive
    ? preserveExistingEnvelope
      ? (base?.sensitiveEncrypted ?? null)
      : encrypt(JSON.stringify(resolvedSensitive))
    : null;
  const sensitivePlaintext = encryptSensitive
    ? {
        sexualActivity: false,
        protectedSex: null,
        pregnancyTest: null,
        progesteroneTest: null,
        contraceptive: null,
      }
    : { ...resolvedSensitive };

  const baseData: Prisma.CycleDayLogUncheckedUpdateInput = {
    flow,
    intermenstrualBleeding,
    basalBodyTempC,
    temperatureExcluded,
    ovulationTest,
    cervicalMucus,
    cervixPosition,
    cervixFirmness,
    cervixOpening,
    sexualActivity: sensitivePlaintext.sexualActivity,
    protectedSex: sensitivePlaintext.protectedSex,
    pregnancyTest: sensitivePlaintext.pregnancyTest,
    progesteroneTest: sensitivePlaintext.progesteroneTest,
    contraceptive: sensitivePlaintext.contraceptive,
    sensitiveEncrypted,
    notesEncrypted,
  };

  // Did anything actually change vs the stored row? Compare the resolved
  // PLAINTEXT values (note + sensitive), never ciphertext.
  let changed = !existing;
  if (existing) {
    changed =
      (existing.flow ?? null) !== flow ||
      existing.intermenstrualBleeding !== intermenstrualBleeding ||
      (existing.basalBodyTempC ?? null) !== basalBodyTempC ||
      existing.temperatureExcluded !== temperatureExcluded ||
      (existing.ovulationTest ?? null) !== ovulationTest ||
      (existing.cervicalMucus ?? null) !== cervicalMucus ||
      (existing.cervixPosition ?? null) !== cervixPosition ||
      (existing.cervixFirmness ?? null) !== cervixFirmness ||
      (existing.cervixOpening ?? null) !== cervixOpening ||
      // When the stored envelope was undecryptable and we preserve it
      // verbatim (no sensitive field supplied), the sensitive values cannot
      // be compared meaningfully — skip them. An explicit sensitive write
      // compares the resolved values against the (default) stored ones.
      (!preserveExistingEnvelope &&
        (storedSensitive.sexualActivity !== resolvedSensitive.sexualActivity ||
          storedSensitive.protectedSex !== resolvedSensitive.protectedSex ||
          storedSensitive.pregnancyTest !== resolvedSensitive.pregnancyTest ||
          storedSensitive.progesteroneTest !==
            resolvedSensitive.progesteroneTest ||
          storedSensitive.contraceptive !== resolvedSensitive.contraceptive)) ||
      noteChanged ||
      adopt ||
      existing.deletedAt !== null ||
      (Boolean(entry.externalId) && existing.date !== entry.date);
  }

  const updateData: Prisma.CycleDayLogUncheckedUpdateInput = {
    ...baseData,
    ...(entry.externalId ? { date: entry.date } : {}),
    ...(adopt ? { source, externalId: entry.externalId ?? null } : {}),
    ...(attributedCycleId !== null ? { cycleId: attributedCycleId } : {}),
    deletedAt: null,
    // Only bump syncVersion when a field actually changed — an unchanged
    // re-post must be a true no-op on the /api/sync/changes feed so other
    // devices don't re-pull an identical row.
    ...(changed ? { syncVersion: { increment: 1 } } : {}),
  };

  const row = await db.cycleDayLog.upsert({
    where,
    create: {
      userId,
      date: entry.date,
      tz,
      source,
      externalId: entry.externalId ?? null,
      cycleId: attributedCycleId,
      flow,
      intermenstrualBleeding,
      basalBodyTempC,
      temperatureExcluded,
      ovulationTest,
      cervicalMucus,
      cervixPosition,
      cervixFirmness,
      cervixOpening,
      sexualActivity: sensitivePlaintext.sexualActivity,
      protectedSex: sensitivePlaintext.protectedSex,
      pregnancyTest: sensitivePlaintext.pregnancyTest,
      progesteroneTest: sensitivePlaintext.progesteroneTest,
      contraceptive: sensitivePlaintext.contraceptive,
      sensitiveEncrypted,
      notesEncrypted,
    },
    update: updateData,
    select: { id: true },
  });
  return { id: row.id, existed: existing !== null, changed };
}

/** Prisma P2002 (unique constraint) detector without importing the runtime. */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

/**
 * Resolve the stored plaintext sensitive fields (envelope OR columns).
 * `decryptable` is false ONLY when an envelope is present but could not be
 * decrypted — the returned `values` are then DEFAULTS and the caller must not
 * re-encrypt them back over the column.
 */
function mergeStoredSensitive(existing: ExistingRow): {
  values: SensitiveFields;
  decryptable: boolean;
} {
  if (existing.sensitiveEncrypted) {
    const dec = decryptSensitive(existing.sensitiveEncrypted);
    if (!dec.ok) {
      return {
        values: {
          sexualActivity: false,
          protectedSex: null,
          pregnancyTest: null,
          progesteroneTest: null,
          contraceptive: null,
        },
        decryptable: false,
      };
    }
    return {
      values: {
        sexualActivity: dec.values.sexualActivity ?? false,
        protectedSex: dec.values.protectedSex ?? null,
        pregnancyTest: dec.values.pregnancyTest ?? null,
        progesteroneTest: dec.values.progesteroneTest ?? null,
        contraceptive: dec.values.contraceptive ?? null,
      },
      decryptable: true,
    };
  }
  return {
    values: {
      sexualActivity: existing.sexualActivity,
      protectedSex: existing.protectedSex,
      pregnancyTest: existing.pregnancyTest,
      progesteroneTest: existing.progesteroneTest,
      contraceptive: existing.contraceptive,
    },
    decryptable: true,
  };
}
