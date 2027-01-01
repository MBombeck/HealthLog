/**
 * Conditions, Immunizations, MedicationStatements and Encounters of a FHIR
 * Bundle onto the record's own models, one row per resource, deduplicated by
 * resource id through the `FhirImportedResource` ledger.
 *
 *   Condition           → IllnessEpisode (label, onset, resolution). A
 *                         refuted or entered-in-error Condition is skipped.
 *   Immunization        → VaccinationRecord, on the free-text arm (the
 *                         vaccine as the portal names it, the batch, the dose
 *                         number, where it was given), or on the catalogue
 *                         entry when HealthLog wrote the file. Only
 *                         `completed` doses.
 *   MedicationStatement → Medication without a schedule and with reminders
 *                         off: an import states what was taken, it does not
 *                         start reminding anybody. Active or ended per status
 *                         and the effective period.
 *   Encounter           → Encounter (when, status, kind from the class, the
 *                         reason encrypted like every visit reason).
 *
 * Each write and its ledger row are one transaction, so a crash between the
 * two cannot import the resource twice.
 */
import { createHash } from "node:crypto";

import type {
  EncounterKind,
  EncounterStatus,
  Prisma,
} from "@/generated/prisma/client";
import { decryptFromBytes, encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { prisma } from "@/lib/db";
import {
  immunizationResourceId,
  isImmunizationResourceId,
  VACCINE_SLUG_SYSTEM,
  vaccinationSiteOf,
  vaccineOf,
} from "@/lib/fhir/immunization-mapping";
import { setMedicationCategory } from "@/lib/medication-category";
import {
  SNOMED_CUTANEOUS_ROUTE,
  storedDeliveryForm,
} from "@/lib/medications/delivery-form";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

import {
  arr,
  codingOf,
  conceptCode,
  conceptText,
  fhirDateKey,
  firstDated,
  firstInstant,
  obj,
  statusCode,
  str,
  type Json,
} from "./fields";
import { ownValue } from "@/lib/own-key";

export const RECORD_RESOURCE_TYPES = [
  "Condition",
  "Immunization",
  "MedicationStatement",
  "Encounter",
] as const;
export type RecordResourceType = (typeof RECORD_RESOURCE_TYPES)[number];

/** The summary line each resource type is counted under. */
export const RECORD_LINE: Record<RecordResourceType, string> = {
  Condition: "condition",
  Immunization: "vaccination",
  MedicationStatement: "medication",
  Encounter: "visit",
};

export type RecordOutcome =
  | { status: "imported" }
  | { status: "duplicate" }
  /** An earlier import wrote it, and the person deleted it here since. */
  | { status: "deleted" }
  | { status: "skipped"; reason: string };

/** The ledger key: the issuer, the type and the resource's id, digested. */
export function resourceKey(
  issuer: string,
  type: string,
  resource: Json,
  fallback: string,
): string {
  const id = str(resource.id, 128);
  return createHash("sha256")
    .update([issuer, type, id ?? `content:${fallback}`].join("\u0000"))
    .digest("hex")
    .slice(0, 40);
}

type Tx = Prisma.TransactionClient;

export interface Built {
  /** What identifies the resource when it carries no id. */
  fallback: string;
  /**
   * `fallback` as an earlier version wrote it for a time without an offset in
   * a repeated hour: it read the second of the two instants east of UTC.
   */
  secondPassFallback?: string | null;
  /**
   * What identifies a resource HealthLog's own export numbered by its place
   * in the list, where `fallback` alone would take two records for one.
   */
  content?: string;
  /**
   * A dose id HealthLog itself gave out, unique whichever address the file
   * came from. It may name a row this person already has.
   */
  ownDoseId?: string;
  create(tx: Tx, userId: string): Promise<string>;
  /** The rows, deleted ones included, that say what this resource says. */
  same(userId: string): Promise<string[]>;
  /** The rows this resource can be when one of its fields was edited. */
  alike?(userId: string): Promise<Array<{ id: string; updatedAt: Date }>>;
}

/** How an entry of HealthLog's own file is kept (`./own-match`). */
export interface RecordMatch {
  key: string;
  /** The record it already is. */
  recordId?: string;
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

function buildCondition(
  r: Json,
  now: Date,
  tz: string,
): Built | { skip: string } {
  const verification = statusCode(r.verificationStatus);
  if (verification === "refuted" || verification === "entered-in-error") {
    return { skip: "not_confirmed" };
  }
  const label = conceptText(r.code, 120);
  if (!label) return { skip: "no_label" };
  const onset = firstDated(
    tz,
    r.onsetDateTime,
    obj(r.onsetPeriod)?.start,
    r.recordedDate,
  );
  if (!onset) return { skip: "no_date" };
  const { at: onsetAt, secondPass } = onset;
  if (onsetAt > now) return { skip: "future_date" };
  const resolvedAt = firstInstant(
    tz,
    r.abatementDateTime,
    obj(r.abatementPeriod)?.end,
  );
  const clinical = statusCode(r.clinicalStatus);
  const ongoing =
    !resolvedAt && (clinical === "active" || clinical === "recurrence");
  return {
    fallback: `${label}|${onsetAt.toISOString()}`,
    secondPassFallback: secondPass && `${label}|${secondPass.toISOString()}`,
    same: async (userId) =>
      ids(
        await prisma.illnessEpisode.findMany({
          where: { userId, label, onsetAt },
          select: { id: true },
        }),
      ),
    alike: (userId) =>
      prisma.illnessEpisode.findMany({
        where: { userId, onsetAt },
        select: { id: true, updatedAt: true },
      }),
    create: async (tx, userId) =>
      (
        await tx.illnessEpisode.create({
          data: {
            userId,
            label,
            type: "OTHER",
            lifecycle: ongoing ? "CHRONIC_ONGOING" : "ACUTE",
            onsetAt,
            resolvedAt:
              resolvedAt && resolvedAt >= onsetAt && resolvedAt <= now
                ? resolvedAt
                : null,
          },
          select: { id: true },
        })
      ).id,
  };
}

function buildImmunization(
  r: Json,
  now: Date,
  tz: string,
): Built | { skip: string } {
  if (statusCode(r.status) !== "completed") return { skip: "not_completed" };
  const name = conceptText(r.vaccineCode, 120);
  if (!name) return { skip: "no_label" };
  const dated = firstDated(tz, r.occurrenceDateTime, r.recorded);
  if (!dated) return { skip: "no_date" };
  // By the day, not the instant: a date alone reads as noon UTC, which for a
  // dose given this morning is still ahead.
  if (dated.dateKey > userDayKey(now, tz)) return { skip: "future_date" };
  // The day the record states, at UTC midnight, as the vaccination model
  // stores it.
  const occurredAt = dayKeyAsUtcMidnight(dated.dateKey);
  const protocol = obj(arr(r.protocolApplied)[0]);
  const dose = protocol?.doseNumberPositiveInt;
  const series = protocol?.seriesDosesPositiveInt;
  const vaccine = vaccineOf(
    codingOf(r.vaccineCode, VACCINE_SLUG_SYSTEM),
    conceptText(r.vaccineCode, 200) ?? name,
  );
  const ownId = str(r.id, 128);
  // A full day only: a month alone would be stored as its first day, a month
  // earlier than the batch actually expires.
  const lotExpiresOn =
    typeof r.expirationDate === "string" && r.expirationDate.length === 10
      ? fhirDateKey(r.expirationDate)
      : null;
  return {
    fallback: `${name}|${occurredAt.toISOString()}`,
    ownDoseId: isImmunizationResourceId(ownId) ? ownId : undefined,
    same: async (userId) =>
      ids(
        await prisma.vaccinationRecord.findMany({
          where: { userId, vaccineName: name, occurredAt },
          select: { id: true },
        }),
      ),
    create: async (tx, userId) =>
      (
        await tx.vaccinationRecord.create({
          data: {
            userId,
            occurredAt,
            ...vaccine,
            lotNumber: str(r.lotNumber, 64),
            lotExpiresOn: lotExpiresOn
              ? dayKeyAsUtcMidnight(lotExpiresOn)
              : null,
            doseNumber:
              typeof dose === "number" && Number.isInteger(dose) && dose > 0
                ? Math.min(dose, 20)
                : null,
            seriesDoses:
              typeof series === "number" &&
              Number.isInteger(series) &&
              series >= 1 &&
              series <= 10
                ? series
                : null,
            site: vaccinationSiteOf(
              (element, system) => conceptCode(r[element], system),
              conceptText(r.site),
            ),
          },
          select: { id: true },
        })
      ).id,
  };
}

function buildMedication(
  r: Json,
  now: Date,
  tz: string,
): Built | { skip: string } {
  const status = statusCode(r.status);
  if (status === "entered-in-error" || status === "not-taken") {
    return { skip: "not_taken" };
  }
  const concept = r.medicationCodeableConcept;
  const name = conceptText(concept, 120);
  if (!name) return { skip: "no_label" };
  const dosage = obj(arr(r.dosage)[0]);
  const dose = str(dosage?.text, 60) ?? "";
  const startDated = firstDated(
    tz,
    obj(r.effectivePeriod)?.start,
    r.effectiveDateTime,
  );
  const start = startDated?.at ?? null;
  const endDated = firstDated(tz, obj(r.effectivePeriod)?.end);
  const end = endDated?.at ?? null;
  const ended =
    status === "completed" ||
    status === "stopped" ||
    (end !== null && end <= now);
  // The course columns are `@db.Date`: the day the record states.
  const startKey = startDated?.dateKey ?? null;
  const endKey = endDated?.dateKey ?? null;
  return {
    fallback: `${name}|${start?.toISOString() ?? ""}`,
    content: `${name}|${dose}|${start?.toISOString() ?? ""}`,
    secondPassFallback:
      startDated?.secondPass &&
      `${name}|${startDated.secondPass.toISOString()}`,
    same: async (userId) =>
      ids(
        await prisma.medication.findMany({
          where: {
            userId,
            name,
            dose,
            startsOn:
              start && startKey && start <= now
                ? dayKeyAsUtcMidnight(startKey)
                : null,
          },
          select: { id: true },
        }),
      ),
    // Without a start day the name alone is too little to go by.
    alike: async (userId) =>
      startKey
        ? prisma.medication.findMany({
            where: { userId, name, startsOn: dayKeyAsUtcMidnight(startKey) },
            select: { id: true, updatedAt: true },
          })
        : [],
    create: async (tx, userId) => {
      const course =
        start && startKey && start <= now
          ? {
              startsOn: dayKeyAsUtcMidnight(startKey),
              endsOn:
                end && endKey && end >= start
                  ? dayKeyAsUtcMidnight(endKey)
                  : null,
            }
          : null;
      const medication = await tx.medication.create({
        data: {
          userId,
          name,
          dose,
          ...(conceptCode(dosage?.route, "snomed.info/sct") ===
            SNOMED_CUTANEOUS_ROUTE && storedDeliveryForm("TOPICAL")),
          asNeeded: dosage?.asNeededBoolean === true,
          notificationsEnabled: false,
          active: !ended,
          rxNormCode: conceptCode(concept, "rxnorm"),
          atcCode: conceptCode(concept, "atc"),
          ...(course
            ? {
                startsOn: course.startsOn,
                endsOn: course.endsOn,
                courses: {
                  create: {
                    userId,
                    startsOn: course.startsOn,
                    endsOn: course.endsOn,
                  },
                },
              }
            : {}),
        },
        select: { id: true },
      });
      await setMedicationCategory(medication.id, undefined, tx);
      return medication.id;
    },
  };
}

const ENCOUNTER_STATUS: Record<string, EncounterStatus> = {
  finished: "DONE",
  "in-progress": "DONE",
  onleave: "DONE",
  arrived: "DONE",
  triaged: "DONE",
  planned: "PLANNED",
  cancelled: "CANCELLED",
};

const ENCOUNTER_CLASS: Record<string, EncounterKind> = {
  EMER: "EMERGENCY",
  IMP: "HOSPITAL",
  ACUTE: "HOSPITAL",
  NONAC: "HOSPITAL",
  OBSENC: "HOSPITAL",
  SS: "PROCEDURE",
  PRENC: "PREVENTIVE",
};

function buildEncounter(r: Json, tz: string): Built | { skip: string } {
  const status = ownValue(ENCOUNTER_STATUS, statusCode(r.status) ?? "");
  if (!status) return { skip: "not_a_visit" };
  const occurred = firstDated(tz, obj(r.period)?.start, obj(r.period)?.end);
  if (!occurred) return { skip: "no_date" };
  const { at: occurredAt, secondPass } = occurred;
  const classCode = str(obj(r.class)?.code, 16)?.toUpperCase() ?? "";
  const reason =
    conceptText(arr(r.reasonCode)[0], 500) ?? conceptText(arr(r.type)[0], 500);
  const kind = ownValue(ENCOUNTER_CLASS, classCode) ?? "OTHER";
  return {
    fallback: `${occurredAt.toISOString()}|${reason ?? ""}`,
    content: `${occurredAt.toISOString()}|${kind}|${reason ?? ""}`,
    secondPassFallback:
      secondPass && `${secondPass.toISOString()}|${reason ?? ""}`,
    same: async (userId) =>
      ids(
        (
          await prisma.encounter.findMany({
            where: { userId, occurredAt, status, kind },
            select: { id: true, reasonEncrypted: true },
          })
        ).filter(
          (e) =>
            (e.reasonEncrypted ? decryptFromBytes(e.reasonEncrypted) : null) ===
            (reason ?? null),
        ),
      ),
    alike: (userId) =>
      prisma.encounter.findMany({
        where: { userId, occurredAt },
        select: { id: true, updatedAt: true },
      }),
    create: async (tx, userId) =>
      (
        await tx.encounter.create({
          data: {
            userId,
            occurredAt,
            status,
            kind,
            reasonEncrypted: reason ? encryptToBytes(reason) : null,
          },
          select: { id: true },
        })
      ).id,
  };
}

export function buildRecord(
  type: RecordResourceType,
  resource: Json,
  now: Date,
  tz: string,
): Built | { skip: string } {
  switch (type) {
    case "Condition":
      return buildCondition(resource, now, tz);
    case "Immunization":
      return buildImmunization(resource, now, tz);
    case "MedicationStatement":
      return buildMedication(resource, now, tz);
    case "Encounter":
      return buildEncounter(resource, tz);
  }
}

async function heldUnder(
  userId: string,
  resourceType: RecordResourceType,
  resourceKey: string,
): Promise<{ recordId: string } | null> {
  return prisma.fhirImportedResource.findUnique({
    where: {
      userId_resourceType_resourceKey: { userId, resourceType, resourceKey },
    },
    select: { recordId: true },
  });
}

/**
 * The record an earlier import wrote for this resource under the key its
 * issuer had then (`legacyIssuer`): the key itself when the same Bundle comes
 * again, else an imported row with the same content that no second resource
 * has claimed (one ledger row). Its id, or null.
 */
async function legacyRecord(
  input: { userId: string; type: RecordResourceType; resource: Json },
  built: Built,
  legacyIssuer: string,
): Promise<string | null> {
  const { userId, type } = input;
  const old = resourceKey(legacyIssuer, type, input.resource, built.fallback);
  const exact = await heldUnder(userId, type, old);
  if (exact) return exact.recordId;
  const candidates = await built.same(userId);
  if (candidates.length === 0) return null;
  const claims = await prisma.fhirImportedResource.groupBy({
    by: ["recordId"],
    where: { userId, resourceType: type, recordId: { in: candidates } },
    _count: { _all: true },
  });
  return claims.find((c) => c._count._all === 1)?.recordId ?? null;
}

/**
 * The ids HealthLog gives a person's doses, read on the first call only. A
 * deleted dose counts: an import does not bring it back.
 */
export function ownDoseIds(userId: string): () => Promise<ReadonlySet<string>> {
  let read: Promise<ReadonlySet<string>> | undefined;
  return () =>
    (read ??= prisma.vaccinationRecord
      .findMany({ where: { userId }, select: { id: true } })
      .then((rows) => new Set(rows.map((r) => immunizationResourceId(r.id)))));
}

/** A record the ledger names: still here, or deleted by the person. */
async function heldOutcome(
  userId: string,
  type: RecordResourceType,
  id: string,
): Promise<RecordOutcome> {
  const live = { where: { id, userId, deletedAt: null } };
  const here =
    type === "MedicationStatement"
      ? await prisma.medication.count({ where: { id, userId } })
      : type === "Condition"
        ? await prisma.illnessEpisode.count(live)
        : type === "Encounter"
          ? await prisma.encounter.count(live)
          : await prisma.vaccinationRecord.count(live);
  return { status: here > 0 ? "duplicate" : "deleted" };
}

/**
 * Write one record resource unless the ledger already holds it. A resource
 * whose issuer changed (`legacyIssuer`, the key an earlier version derived)
 * and that an earlier import already wrote is re-keyed onto that record: a
 * second ledger row under the current key, nothing written twice.
 */
export async function importRecordResource(input: {
  userId: string;
  issuer: string;
  legacyIssuer?: string;
  /** Set for an entry numbered by its place; its id is not read then. */
  match?: RecordMatch;
  /** `ownDoseIds` of the person, shared by every entry of a file. */
  ownDoseIds?: () => Promise<ReadonlySet<string>>;
  type: RecordResourceType;
  resource: Json;
  now: Date;
  /** The person's zone, for a time the record gives without an offset. */
  tz: string;
}): Promise<RecordOutcome> {
  const built = buildRecord(input.type, input.resource, input.now, input.tz);
  if ("skip" in built) return { status: "skipped", reason: built.skip };
  const key =
    input.match?.key ??
    resourceKey(
      built.ownDoseId ? "urn" : input.issuer,
      input.type,
      input.resource,
      built.fallback,
    );
  const held = await heldUnder(input.userId, input.type, key);
  if (held) return heldOutcome(input.userId, input.type, held.recordId);
  if (built.ownDoseId) {
    const own = await (input.ownDoseIds ?? ownDoseIds(input.userId))();
    if (own.has(built.ownDoseId)) return { status: "duplicate" };
  }
  if (built.secondPassFallback && !input.match) {
    const old = resourceKey(
      input.issuer,
      input.type,
      input.resource,
      built.secondPassFallback,
    );
    const before = await heldUnder(input.userId, input.type, old);
    if (before) return heldOutcome(input.userId, input.type, before.recordId);
  }
  const earlier = input.match
    ? input.match.recordId
    : input.legacyIssuer
      ? await legacyRecord(input, built, input.legacyIssuer)
      : null;
  try {
    if (earlier) {
      await prisma.fhirImportedResource.create({
        data: {
          userId: input.userId,
          resourceType: input.type,
          resourceKey: key,
          recordId: earlier,
        },
      });
      return heldOutcome(input.userId, input.type, earlier);
    }
    await prisma.$transaction(async (tx) => {
      const recordId = await built.create(tx, input.userId);
      await tx.fhirImportedResource.create({
        data: {
          userId: input.userId,
          resourceType: input.type,
          resourceKey: key,
          recordId,
        },
      });
    });
  } catch (err) {
    // Two runs racing on one resource: the ledger's unique key decides.
    if ((err as { code?: string }).code === "P2002") {
      return { status: "duplicate" };
    }
    throw err;
  }
  return { status: "imported" };
}
