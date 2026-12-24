/**
 * The structured clinical records on the doctor report: labs, illness
 * episodes, allergies and family history.
 *
 * Each one is its own leaf and its own read. A refused leaf is not queried at
 * all — the payload reflects "this was never fetched", not "this was fetched
 * and then dropped". No free-text note column is ever selected on this path;
 * the only decrypted free text is the allergy reaction, which is what an
 * allergy record is for.
 *
 * Split out of the aggregator with the selection rework.
 */
import { prisma } from "@/lib/db";
import { deriveSeries } from "@/lib/vaccinations/series";
import {
  CUSTOM_VACCINE_RESOLVE_SELECT,
  customLookupOf,
  resolveVaccineEntry,
} from "@/lib/vaccinations/resolve-vaccine-entry";
import {
  isLabDateOnly,
  labReadingDaySearchRange,
} from "@/lib/labs/reading-day";
import { resolveEffectiveReferenceRange } from "@/lib/labs/reference-range";
import { getEvent } from "@/lib/logging/context";
import { decryptAllergyReaction } from "@/lib/doctor-report-helpers";
import type { DoctorReportData } from "@/lib/doctor-report-types";
import { decryptFromBytes } from "@/lib/ai/coach/bytes-codec";
import {
  deriveSeriesStatus,
  summarizeSessions,
} from "@/lib/treatment-series/derive";
import { loadSeriesSessions } from "@/lib/treatment-series/service";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import { decryptHealthProfileFactValue } from "@/lib/profile/health-facts";
import { loadLifeClinicalSummary } from "@/lib/profile/life-circumstances";
import {
  HEALTH_PROFILE_FACT_KINDS,
  type HealthProfileFactKind,
  type HealthProfileFactValue,
} from "@/lib/validations/health-profile-facts";

/**
 * Structured lab results over the window, reduced to the latest reading per
 * marker with a count, so the report is a concise panel rather than a raw
 * dump. Readings group by their biomarker and carry its name; a legacy
 * unlinked reading groups by its own name, case-insensitively.
 *
 * A reading stated by its date belongs to the window by that date: it stands
 * at noon UTC, which from UTC+12 on is outside the day it names.
 */
export async function loadLabResults(
  userId: string,
  start: Date,
  end: Date,
  timeZone: string,
): Promise<DoctorReportData["labResults"]> {
  const firstDay = userDayKey(start, timeZone);
  const lastDay = userDayKey(end, timeZone);
  const found = await prisma.labResult.findMany({
    where: {
      userId,
      takenAt: {
        gte: labReadingDaySearchRange(firstDay).gte,
        lt: labReadingDaySearchRange(lastDay).lt,
      },
      deletedAt: null,
    },
    orderBy: { takenAt: "asc" },
    select: {
      panel: true,
      analyte: true,
      value: true,
      valueText: true,
      unit: true,
      referenceLow: true,
      referenceHigh: true,
      sourceReferenceLow: true,
      sourceReferenceHigh: true,
      sourceReferenceText: true,
      sourceUnit: true,
      sourceValue: true,
      takenAt: true,
      biomarkerId: true,
      biomarker: { select: { name: true, panel: true } },
    },
  });
  const rows = found.filter(({ takenAt }) => {
    if (!isLabDateOnly(takenAt)) return takenAt >= start && takenAt <= end;
    const day = dateOnlyKey(takenAt);
    return day >= firstDay && day <= lastDay;
  });
  const byAnalyte = new Map<
    string,
    NonNullable<DoctorReportData["labResults"]>[number]
  >();
  for (const r of rows) {
    // One line per marker: readings filed under one biomarker are one series
    // whatever each report printed (a merge keeps the printed `analyte` on
    // every reading), and the marker's own name heads it. A legacy unlinked
    // reading still groups by its name.
    const key = r.biomarkerId
      ? `bm:${r.biomarkerId}`
      : `analyte:${r.analyte.toLowerCase()}`;
    const prev = byAnalyte.get(key);
    // The row already stamps the catalog band it was written under; the
    // reading's own report window, when present, is what the physician read
    // the value against, so it wins here exactly as it does on every other
    // lab surface.
    const range = resolveEffectiveReferenceRange(
      r.referenceLow,
      r.referenceHigh,
      r,
    );
    byAnalyte.set(key, {
      panel: r.biomarker?.panel ?? r.panel,
      analyte: r.biomarker?.name ?? r.analyte,
      value: r.value,
      valueText: r.valueText,
      unit: r.unit,
      sourceValue: r.sourceValue,
      referenceLow: range.low,
      referenceHigh: range.high,
      catalogReferenceLow: range.catalogLow,
      catalogReferenceHigh: range.catalogHigh,
      sourceReferenceText: range.sourceText,
      referenceOrigin: range.origin,
      referenceDivergesFromCatalog: range.divergesFromCatalog,
      takenAt: r.takenAt.toISOString(),
      count: (prev?.count ?? 0) + 1,
    });
  }
  const collapsed = Array.from(byAnalyte.values());
  return collapsed.length > 0 ? collapsed : null;
}

/**
 * Illness / condition episodes overlapping the window. An episode overlaps
 * when it began on or before the window end AND is either still ongoing or
 * resolved on or after the window start. Labels, lifecycle, dates and, since
 * v1.39.2, the body site and side; never the note. The site decrypts
 * fail-soft per row, the stance `loadSurgicalHistory` takes.
 */
export async function loadIllnessEpisodes(
  userId: string,
  start: Date,
  end: Date,
): Promise<DoctorReportData["illnessEpisodes"]> {
  const rows = await prisma.illnessEpisode.findMany({
    where: {
      userId,
      deletedAt: null,
      onsetAt: { lte: end },
      OR: [{ resolvedAt: null }, { resolvedAt: { gte: start } }],
    },
    orderBy: { onsetAt: "asc" },
    select: {
      label: true,
      type: true,
      lifecycle: true,
      onsetAt: true,
      resolvedAt: true,
      bodySiteEncrypted: true,
      laterality: true,
    },
  });
  const site = (value: Uint8Array | null): string | null => {
    if (!value || value.byteLength === 0) return null;
    try {
      return decryptFromBytes(value).trim() || null;
    } catch {
      getEvent()?.addWarning(
        `doctor-report: condition bodySite decrypt failed for ${userId}`,
      );
      return null;
    }
  };
  const mapped = rows.map((e) => {
    const bodySite = site(e.bodySiteEncrypted);
    return {
      label: e.label,
      type: e.type,
      lifecycle: e.lifecycle,
      onsetAt: e.onsetAt.toISOString(),
      resolvedAt: e.resolvedAt ? e.resolvedAt.toISOString() : null,
      bodySite,
      // A side with no site is not shown anywhere, so it is not carried.
      laterality: bodySite ? e.laterality : null,
    };
  });
  return mapped.length > 0 ? mapped : null;
}

/**
 * Visits inside the window, with the conditions each was filed against.
 *
 * The two free-text columns are `Bytes` ciphertext and decrypt fail-soft, the
 * same stance the allergy reaction takes: a key-rotation gap on one row reads
 * as a visit with no reason recorded rather than as a failed report. `kind` and
 * `status` cross as enum constants — the renderer names them in the REPORT's
 * language, which is the reading clinician's.
 *
 * A visit that was called off or missed did not happen and is not in the
 * report. One still marked as planned is, and both renderers say so: nothing
 * turns a booked visit into an attended one but the person, so leaving it out
 * would drop a visit that took place and was never updated. An appointment
 * later than `now` is no visit yet.
 *
 * The condition labels come off the link rows directly rather than through the
 * link service: this is a read of the OWNER's own record for the owner's own
 * report, with no grant to narrow against and no redaction to apply, and the
 * service's per-family visibility predicate has no meaning here.
 */
export async function loadVisits(
  userId: string,
  start: Date,
  end: Date,
  now: Date = new Date(),
): Promise<DoctorReportData["visits"]> {
  const rows = await prisma.encounter.findMany({
    where: {
      userId,
      deletedAt: null,
      status: { in: ["DONE", "PLANNED"] },
      occurredAt: { gte: start, lte: end < now ? end : now },
    },
    orderBy: { occurredAt: "asc" },
    select: {
      occurredAt: true,
      kind: true,
      status: true,
      reasonEncrypted: true,
      outcomeEncrypted: true,
      practitioner: { select: { name: true, specialty: true } },
      conditionLinks: {
        select: { episode: { select: { label: true, deletedAt: true } } },
      },
    },
  });

  const decrypt = (
    value: Uint8Array | null,
    field: "reason" | "outcome",
  ): string | null => {
    if (!value || value.byteLength === 0) return null;
    try {
      return decryptFromBytes(value);
    } catch {
      getEvent()?.addWarning(
        `doctor-report: visit ${field} decrypt failed for ${userId}`,
      );
      return null;
    }
  };

  const mapped = rows.map((row) => ({
    occurredAt: row.occurredAt.toISOString(),
    kind: row.kind,
    status: row.status,
    practitionerName: row.practitioner?.name ?? null,
    practitionerSpecialty: row.practitioner?.specialty ?? null,
    reason: decrypt(row.reasonEncrypted, "reason"),
    outcome: decrypt(row.outcomeEncrypted, "outcome"),
    // A condition the person has since deleted is not named in a clinical
    // document: the link row survives the soft delete, and printing a label
    // they removed would put a withdrawn diagnosis in front of a doctor.
    conditionLabels: row.conditionLinks
      .filter((link) => link.episode?.deletedAt === null)
      .map((link) => link.episode.label),
  }));
  return mapped.length > 0 ? mapped : null;
}

/**
 * The treatment series the window touched: a session of it took place
 * inside the window, or it was running during it (started on or before the
 * window's end and not ended or run out before its start). Progress is derived
 * from the sessions exactly as the record shows it (`deriveSeries*`), so the
 * report reproduces the numbers on screen. The note is never read here.
 */
export async function loadTreatmentSeriesReport(
  userId: string,
  start: Date,
  end: Date,
  timezone: string,
  now: Date = new Date(),
): Promise<DoctorReportData["treatmentSeries"]> {
  const rows = await prisma.treatmentSeries.findMany({
    where: { userId, deletedAt: null, startsOn: { lte: end } },
    orderBy: [{ startsOn: "asc" }, { id: "asc" }],
    select: {
      id: true,
      titleEncrypted: true,
      kind: true,
      plannedSessions: true,
      startsOn: true,
      validUntil: true,
      endedOn: true,
      prescriber: { select: { name: true } },
      performer: { select: { name: true } },
      conditionLinks: {
        orderBy: { createdAt: "asc" },
        select: { episode: { select: { label: true, deletedAt: true } } },
      },
    },
  });
  if (rows.length === 0) return null;
  const sessions = await loadSeriesSessions(
    prisma,
    userId,
    rows.map((r) => r.id),
  );
  const today = userDayKey(now, timezone);
  const startKey = userDayKey(start, timezone);
  const mapped = rows.flatMap((row) => {
    const facts = sessions.get(row.id) ?? [];
    const inWindow = facts.some(
      (f) =>
        f.status === "DONE" && f.occurredAt >= start && f.occurredAt <= end,
    );
    const validUntil = row.validUntil ? dateOnlyKey(row.validUntil) : null;
    const endedOn = row.endedOn ? dateOnlyKey(row.endedOn) : null;
    const closedBefore =
      (endedOn !== null && endedOn < startKey) ||
      (validUntil !== null && validUntil < startKey);
    if (!inWindow && closedBefore) return [];
    const summary = summarizeSessions(facts, now);
    let title: string | null = null;
    try {
      title = decryptFromBytes(row.titleEncrypted);
    } catch {
      getEvent()?.addWarning(
        `doctor-report: treatment series title decrypt failed for ${userId}`,
      );
    }
    return [
      {
        title,
        kind: row.kind,
        status: deriveSeriesStatus(
          { plannedSessions: row.plannedSessions, validUntil, endedOn },
          summary.done,
          today,
        ),
        done: summary.done,
        plannedSessions: row.plannedSessions,
        startsOn: dateOnlyKey(row.startsOn),
        validUntil,
        endedOn,
        firstSessionAt: summary.firstSessionAt?.toISOString() ?? null,
        lastSessionAt: summary.lastSessionAt?.toISOString() ?? null,
        prescriberName: row.prescriber?.name ?? null,
        performerName: row.performer?.name ?? null,
        // A condition the person deleted is not named in a clinical document.
        conditionLabels: row.conditionLinks
          .filter((link) => link.episode.deletedAt === null)
          .map((link) => link.episode.label),
      },
    ];
  });
  return mapped.length > 0 ? mapped : null;
}

/**
 * The surgical history: every procedure that happened, oldest first.
 *
 * Reference data, not windowed — like the immunization history below, it is a
 * lifetime answer, and a report over the last 90 days that left out a knee
 * operation from 2011 would answer "what surgeries have you had" wrongly.
 * Planned, cancelled and missed procedures are not surgical history. The three
 * free-text columns decrypt fail-soft per row, the same stance `loadVisits`
 * takes.
 */
export async function loadSurgicalHistory(
  userId: string,
): Promise<DoctorReportData["surgicalHistory"]> {
  const rows = await prisma.encounter.findMany({
    where: { userId, deletedAt: null, kind: "PROCEDURE", status: "DONE" },
    orderBy: { occurredAt: "asc" },
    select: {
      occurredAt: true,
      reasonEncrypted: true,
      outcomeEncrypted: true,
      bodySiteEncrypted: true,
      laterality: true,
      practitioner: { select: { name: true } },
    },
  });
  if (rows.length === 0) return null;

  const decrypt = (
    value: Uint8Array | null,
    field: "reason" | "outcome" | "bodySite",
  ): string | null => {
    if (!value || value.byteLength === 0) return null;
    try {
      return decryptFromBytes(value);
    } catch {
      getEvent()?.addWarning(
        `doctor-report: procedure ${field} decrypt failed for ${userId}`,
      );
      return null;
    }
  };

  return rows.map((row) => ({
    occurredAt: row.occurredAt.toISOString(),
    procedure: decrypt(row.reasonEncrypted, "reason"),
    bodySite: decrypt(row.bodySiteEncrypted, "bodySite"),
    laterality: row.laterality,
    outcome: decrypt(row.outcomeEncrypted, "outcome"),
    practitionerName: row.practitioner?.name ?? null,
  }));
}

/**
 * The immunization history. Reference data, not time-windowed — an Impfpass is
 * a lifetime document, so like allergies it ignores the report window.
 *
 * The series positions are derived server-side over the whole live set (the
 * same derivation the list and the API use), so the report reproduces exactly
 * the numbers the person sees on screen and no client re-derives them. No note
 * column is read on this path — an Impfreaktion is the person's private note,
 * not part of a handed-over record.
 */
export async function loadImmunizations(
  userId: string,
): Promise<DoctorReportData["immunizations"]> {
  const rows = await prisma.vaccinationRecord.findMany({
    where: { userId, deletedAt: null },
    orderBy: { occurredAt: "asc" },
    select: {
      id: true,
      occurredAt: true,
      antigenSlug: true,
      vaccineName: true,
      lotNumber: true,
      lotExpiresOn: true,
      seriesDoses: true,
      doseNumber: true,
      site: true,
      practitioner: { select: { name: true } },
      // v1.42 (#1005) — the person's own definition: its antigens place the
      // dose in a series, and its name stands in when the dose has none.
      customVaccineId: true,
      customVaccine: { select: CUSTOM_VACCINE_RESOLVE_SELECT },
    },
  });
  if (rows.length === 0) return null;

  const customs = customLookupOf(rows.map((row) => row.customVaccine));
  const series = deriveSeries(
    rows.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt,
      antigenSlug: row.antigenSlug,
      customVaccineId: row.customVaccineId,
      doseNumber: row.doseNumber,
      seriesDoses: row.seriesDoses,
    })),
    customs,
  );

  return rows.map((row) => ({
    occurredAt: row.occurredAt.toISOString(),
    antigenSlug: row.antigenSlug,
    vaccineName:
      row.vaccineName ?? resolveVaccineEntry(row, customs)?.name ?? null,
    lotNumber: row.lotNumber,
    lotExpiresOn: row.lotExpiresOn ? dateOnlyKey(row.lotExpiresOn) : null,
    site: row.site,
    practitionerName: row.practitioner?.name ?? null,
    series: (series.get(row.id) ?? []).map((position) => ({
      antigen: position.antigen,
      position: position.position,
      total: position.total,
      booster: position.booster,
    })),
  }));
}

/**
 * Structured allergy records. Reference data, not time-windowed — a
 * penicillin allergy does not expire with the report window.
 *
 * The reaction description decrypts fail-soft per row. A reaction that WAS
 * recorded but cannot be read is flagged rather than silently blanked, so the
 * renderer prints an honest marker instead of a clinician-facing export
 * reading as "no reaction recorded".
 */
export async function loadAllergies(
  userId: string,
): Promise<DoctorReportData["allergies"]> {
  const rows = await prisma.allergy.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: {
      substance: true,
      category: true,
      type: true,
      severity: true,
      status: true,
      reactionEncrypted: true,
      onsetAt: true,
    },
  });
  const mapped = rows.map((r) => {
    const { reaction, reactionUnreadable } = decryptAllergyReaction(
      r.reactionEncrypted,
    );
    if (reactionUnreadable) {
      getEvent()?.addWarning(
        `doctor-report: allergy reaction decrypt failed for ${userId} (substance=${r.substance})`,
      );
    }
    return {
      substance: r.substance,
      category: r.category,
      type: r.type,
      severity: r.severity,
      status: r.status,
      onsetAt: r.onsetAt?.toISOString() ?? null,
      reaction,
      reactionUnreadable,
    };
  });
  return mapped.length > 0 ? mapped : null;
}

/** Structured family history. Same stance as allergies: reference data. */
export async function loadFamilyHistory(
  userId: string,
): Promise<DoctorReportData["familyHistory"]> {
  const rows = await prisma.familyHistoryEntry.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: { relationship: true, condition: true, ageAtOnset: true },
  });
  return rows.length > 0 ? rows : null;
}

/**
 * Chronic conditions and the three current structured facts. The caller owns
 * the selection gate, so reaching this function always means ANAMNESIS was
 * explicitly selected. It returns an object even with no rows so the renderer
 * can label each absence honestly.
 */
export async function loadAnamnesis(
  userId: string,
): Promise<NonNullable<DoctorReportData["anamnesis"]>> {
  const [profile, factRows, life] = await Promise.all([
    prisma.userHealthProfile.findUnique({
      where: { userId },
      select: { conditionsEncrypted: true },
    }),
    prisma.healthProfileFactRevision.findMany({
      where: {
        userId,
        // The three closed kinds; the life-circumstance kinds arrive through
        // `loadLifeClinicalSummary` with their own codec.
        kind: { in: [...HEALTH_PROFILE_FACT_KINDS] },
        validUntil: null,
        supersededByRevisionId: null,
      },
      select: { kind: true, valueEncrypted: true },
    }),
    loadLifeClinicalSummary(userId),
  ]);

  let conditions: string | null = null;
  let conditionsUnreadable = false;
  if (profile?.conditionsEncrypted) {
    try {
      const value = decryptFromBytes(profile.conditionsEncrypted).trim();
      conditions = value.length > 0 ? value : null;
    } catch (error) {
      conditionsUnreadable = true;
      getEvent()?.addWarning(
        `doctor-report: conditions decrypt failed for ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  const values: Record<HealthProfileFactKind, HealthProfileFactValue | null> = {
    SMOKING_STATUS: null,
    ALCOHOL_PATTERN: null,
    SHIFT_SCHEDULE: null,
  };
  const unreadableFacts: HealthProfileFactKind[] = [];
  for (const row of factRows) {
    const kind = row.kind as HealthProfileFactKind;
    const decrypted = decryptHealthProfileFactValue(kind, row.valueEncrypted);
    values[kind] = decrypted.value;
    if (decrypted.unreadable) unreadableFacts.push(kind);
  }

  return {
    conditions,
    conditionsUnreadable,
    smokingStatus: values.SMOKING_STATUS as NonNullable<
      DoctorReportData["anamnesis"]
    >["smokingStatus"],
    alcoholPattern: values.ALCOHOL_PATTERN as NonNullable<
      DoctorReportData["anamnesis"]
    >["alcoholPattern"],
    shiftSchedule: values.SHIFT_SCHEDULE as NonNullable<
      DoctorReportData["anamnesis"]
    >["shiftSchedule"],
    unreadableFacts,
    life,
  };
}
