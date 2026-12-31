/**
 * One vital sign from Apple Health's Health Records
 * (`HKClinicalTypeIdentifierVitalSignRecord`, a FHIR Observation, DSTU2 or
 * R4) as the measurements it states, or the closed reason it states none
 * (#2175). Pure.
 *
 * The codes and units are the FHIR Bundle import's (`fhir-bundle/vitals.ts`),
 * the identity is the lab results' (`external-id.ts`): the issuing
 * institution and the record's id, one digest per record, with the
 * measurement type behind it, so a corrected record meets the rows its first
 * version left.
 *
 * Status, dates and withdrawn records follow `map-observation.ts`, with three
 * differences a vital sign needs: a time without an offset, and the noon a
 * bare day is filed under, are read on the person's clock; the time of issue
 * never stands in for the time of measurement; and a blood pressure panel
 * counts only with both halves.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import {
  arr,
  fhirInstant,
  firstDated,
  obj,
  str,
  type Json,
} from "@/lib/import/fhir-bundle/fields";
import {
  BP_PANEL_CODES,
  heightReading,
  loincCodes,
  VITAL_LOINC,
  vitalReadings,
} from "@/lib/import/fhir-bundle/vitals";
import { validateMeasurementRange } from "@/lib/measurements/value-ranges";
import { userDayKey } from "@/lib/tz/format";

import { fhirIdentityDigest, fhirLabIssuer } from "./external-id";
import {
  OBSERVATION_FINAL,
  OBSERVATION_WITHDRAWN,
  type FhirLabRecordInput,
  type FhirVitalSkipReason,
} from "./types";

export interface MappedVitalRow {
  type: MeasurementType;
  value: number;
  externalId: string;
}

export type FhirVitalMapping =
  | {
      kind: "readings";
      rows: MappedVitalRow[];
      at: Date;
      /**
       * The time as the record names it: an instant, or a bare day, whose
       * noon on the person's clock is `at`.
       */
      stated: string;
      /** When the source wrote this version of the record, when it says so. */
      version: string | null;
      /** Every id the record can hold a row under. */
      externalIds: string[];
    }
  | { kind: "height"; heightCm: number; at: Date }
  | { kind: "withdrawn"; version: string | null; externalIds: string[] }
  | { kind: "skip"; reason: FhirVitalSkipReason };

const EARLIEST = Date.UTC(1900, 0, 1);
/** How far a clinic's clock may run ahead of this one. */
const CLOCK_SLACK_MS = 10 * 60_000;
const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/u;
const WITH_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/u;
/** A year, or a year and a month: it does not say which day. */
const NO_DAY = /^\d{4}(-\d{2})?$/u;

const VITAL_TYPES = [
  ...new Set(Object.values(VITAL_LOINC).map((spec) => spec.type)),
];

function versionOf(resource: Json): string | null {
  for (const raw of [obj(resource.meta)?.lastUpdated, resource.issued]) {
    const ms = typeof raw === "string" ? Date.parse(raw) : NaN;
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return null;
}

/** When it was measured. When it was issued says nothing about that. */
function statedTime(resource: Json): unknown {
  const period = obj(resource.effectivePeriod);
  return [
    resource.effectiveDateTime,
    period?.start,
    period?.end,
    resource.effectiveInstant,
    resource.effectiveTiming,
  ].find((v) => v != null && v !== "");
}

function takenAt(
  resource: Json,
  now: Date,
  tz: string,
): { at: Date; stated: string } | { reason: FhirVitalSkipReason } {
  const raw = statedTime(resource);
  if (raw === undefined) return { reason: "no_date" };
  const field = typeof raw === "string" ? raw.trim() : "";
  const dated = NO_DAY.test(field) ? null : firstDated(tz, field);
  if (!dated || dated.at.getTime() < EARLIEST) {
    return { reason: "invalid_date" };
  }
  if (BARE_DAY.test(field)) {
    if (field > userDayKey(now, tz)) return { reason: "future_date" };
    const noon = fhirInstant(`${field}T12:00`, tz) ?? dated.at;
    // Today's noon can still be ahead.
    return { at: noon < now ? noon : now, stated: field };
  }
  if (dated.at.getTime() > now.getTime() + CLOCK_SLACK_MS) {
    return { reason: "future_date" };
  }
  return {
    at: dated.at,
    // Without an offset the text itself, which a move to another zone leaves.
    stated: WITH_OFFSET.test(field)
      ? dated.at.toISOString()
      : field.slice(0, 40),
  };
}

export function mapFhirVitalRecord(
  input: FhirLabRecordInput,
  { now, tz }: { now: Date; tz: string },
): FhirVitalMapping {
  const skip = (reason: FhirVitalSkipReason): FhirVitalMapping => ({
    kind: "skip",
    reason,
  });
  const resource = obj(input.resource);
  if (!resource || resource.resourceType !== "Observation") {
    return skip("not_observation");
  }
  const issuer = fhirLabIssuer(input);
  const id = input.identifier?.trim() || str(resource.id);
  const base = id
    ? `fhirv:${fhirIdentityDigest([issuer, "Observation", id])}`
    : null;
  const externalIds = (of: string) => VITAL_TYPES.map((t) => `${of}:${t}`);
  const version = versionOf(resource);

  const status = str(resource.status)?.toLowerCase() ?? "";
  if (OBSERVATION_WITHDRAWN.has(status)) {
    return base
      ? { kind: "withdrawn", version, externalIds: externalIds(base) }
      : skip("withdrawn");
  }
  if (!OBSERVATION_FINAL.has(status)) return skip("not_final");

  const time = takenAt(resource, now, tz);
  if ("reason" in time) return skip(time.reason);

  const height = heightReading(resource);
  if (height) {
    return "reason" in height
      ? skip(height.reason)
      : { kind: "height", heightCm: height.value, at: time.at };
  }

  const panel = loincCodes(resource.code).some((c) => BP_PANEL_CODES.has(c));
  if (
    panel &&
    arr(resource.component).length === 0 &&
    (arr(resource.hasMember).length > 0 || arr(resource.related).length > 0)
  ) {
    return skip("panel_header");
  }
  const read = vitalReadings(resource);
  if ("reason" in read) return skip(read.reason);
  if (panel && read.length < 2) return skip("no_value");
  const half = (type: MeasurementType) =>
    read.find((r) => r.type === type)?.value;
  // The two values changed places, or one of them is wrong.
  if (half("BLOOD_PRESSURE_SYS")! < half("BLOOD_PRESSURE_DIA")!) {
    return skip("out_of_range");
  }
  // HealthLog works the BMI out itself, from the weight and the height.
  if (read[0]!.type === "BODY_MASS_INDEX") return skip("computed_value");
  if (read.some((r) => validateMeasurementRange(r.type, r.value) !== null)) {
    return skip("out_of_range");
  }

  // Without an id the content is the identity, as for a lab result: a
  // corrected record then reads as a new one.
  const key =
    base ??
    `fhirvc:${fhirIdentityDigest([
      issuer,
      time.stated,
      ...read.map((r) => `${r.type}=${r.value}`),
    ])}`;
  return {
    kind: "readings",
    ...time,
    version,
    externalIds: externalIds(key),
    rows: read.map(({ type, value }) => ({
      type,
      value,
      externalId: `${key}:${type}`,
    })),
  };
}
