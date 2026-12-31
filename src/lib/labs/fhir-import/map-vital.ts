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
 * Status, dates and withdrawn records follow `map-observation.ts`, with two
 * differences a vital sign needs: a time without an offset is read on the
 * person's clock, and a blood pressure panel counts only with both halves.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import {
  arr,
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
      /** The record names a day and no time; `at` is its noon in UTC. */
      dayOnly: boolean;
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
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/u;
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

function takenAt(
  resource: Json,
  now: Date,
  tz: string,
): { at: Date; dayOnly: boolean } | { reason: FhirVitalSkipReason } {
  const stated = [
    resource.effectiveDateTime,
    obj(resource.effectivePeriod)?.start,
    resource.effectiveInstant,
    resource.issued,
  ].filter((v): v is string => typeof v === "string" && v.trim() !== "");
  if (stated.length === 0) return { reason: "no_date" };
  const field = stated.find(
    (v) => !NO_DAY.test(v.trim()) && firstDated(tz, v) !== null,
  );
  const dated = field ? firstDated(tz, field) : null;
  if (!field || !dated || dated.at.getTime() < EARLIEST) {
    return { reason: "invalid_date" };
  }
  if (DAY_ONLY.test(field.trim())) {
    if (dated.dateKey > userDayKey(now, tz)) return { reason: "future_date" };
    // Today's noon can still be ahead.
    return { at: dated.at < now ? dated.at : now, dayOnly: true };
  }
  if (dated.at.getTime() > now.getTime() + CLOCK_SLACK_MS) {
    return { reason: "future_date" };
  }
  return { at: dated.at, dayOnly: false };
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
      time.at.toISOString(),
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
