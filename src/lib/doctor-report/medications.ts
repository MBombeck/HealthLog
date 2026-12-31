/**
 * The medication half of the doctor report: the per-dose administration
 * ledger and the GLP-1 therapy block.
 *
 * Four leaves cover this domain and each one is a separate release decision:
 * the drug list, the administration ledger, the adherence figures, and the
 * GLP-1 block. A clinician usually wants the list and the adherence rate; the
 * ledger is every logged dose and the GLP-1 block carries a dose history and
 * side-effect tallies, which is a different conversation.
 *
 * Split out of the aggregator with the selection rework.
 */
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import { readNote } from "@/lib/crypto/note-cipher";
import type {
  DoctorReportCompliance,
  DoctorReportData,
} from "@/lib/doctor-report-types";
import { resolveMaxMedicationAdministrations } from "@/lib/doctor-report-helpers";
import { doseHistory, plansDiffer } from "@/lib/medications/dose-on-day";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { matchGlp1SideEffectTags } from "@/lib/medications/glp1-side-effect-tag-match";
import type { Glp1SideEffectTag } from "@/lib/medications/glp1-side-effect-tags";
import type { stoppedMedications } from "./collect-medications";

/** The medication columns the ledger and the GLP-1 block read. */
export interface MedicationRowForReport {
  id: string;
  name: string;
  dose: string | null;
  doseSetAt: Date | null;
  doseStoodSince: Date;
  treatmentClass: string | null;
  schedules: Parameters<typeof plansDiffer>[0];
  /** The steps up to the report's last day. */
  doseChanges: Array<{
    effectiveFrom: Date;
    doseValue: number;
    doseUnit: string;
    createdAt: Date;
    note: string | null;
    noteEncrypted: Uint8Array | null;
  }>;
  /** Steps that began after the report's last day. */
  _count?: { doseChanges: number };
  intakeEvents: Array<{ takenAt: Date | null; injectionSite: string | null }>;
}

/**
 * The doses of one medication for the report: the list, the ledger and the
 * GLP-1 block all ask here, so they cannot name two for one day. With a later
 * step on record the medication's own dose says nothing about the last one in
 * the report's period.
 */
export function reportDoseHistory(
  m: Pick<
    MedicationRowForReport,
    "dose" | "doseSetAt" | "doseStoodSince" | "doseChanges" | "_count"
  >,
  timeZone: string,
) {
  return doseHistory(m.doseChanges, timeZone, m._count?.doseChanges ? null : m);
}

/** The intake columns the administration ledger reads. */
export interface IntakeEventRowForReport {
  medicationId: string;
  scheduledFor: Date;
  takenAt: Date | null;
  skipped: boolean;
  /** The amount written with the dose; null when none was. */
  doseTaken: string | null;
  injectionSite: string | null;
  medication: {
    id: string;
    name: string;
    atcCode: string | null;
    rxNormCode: string | null;
    deliveryForm:
      Parameters<typeof shownDeliveryForm>[0]["deliveryForm"] | null;
    appliedToSkin: boolean;
  };
}

export interface AdministrationLedger {
  administrations: NonNullable<DoctorReportData["medicationAdministrations"]>;
  truncation: DoctorReportData["medicationAdministrationsTruncation"];
}

const WRITTEN_DOSE_RE = /^(\d+(?:[.,]\d+)?)\s*([\p{L}%][^\s\d]*)$/u;
// "1,000 IU" may be a thousand; with a zero in front ("0,125 mg") it cannot.
const MAY_BE_THOUSANDS_RE = /^[1-9]\d{0,2}[.,]\d{3}(?!\d)/;

/** A written amount as value and unit ("2,5 mg"), or null when unsure. */
function structuredDose(text: string): { value: number; unit: string } | null {
  if (MAY_BE_THOUSANDS_RE.test(text)) return null;
  const match = WRITTEN_DOSE_RE.exec(text);
  return match
    ? { value: Number(match[1]!.replace(",", ".")), unit: match[2]! }
    : null;
}

/**
 * One entry per ACTED intake — a taken dose (completed) or an explicit skip
 * (not-done). A scheduled-but-unconfirmed slot is not an administration event
 * and is omitted entirely, so the export never asserts an administration that
 * did not happen.
 *
 * An amount written with the dose is what was taken, and goes before all
 * else. Then comes the step of the medication's dose history that applied on
 * that day (`dose-on-day.ts`), as a structured dose, unless its plans take
 * different amounts. No plan fills in for them, today's or an archived one: an
 * edit of an amount alone is not on record, and no amount is better than a
 * wrong one here. A skip records no dose consumed.
 */
export function buildAdministrationLedger(
  medications: readonly MedicationRowForReport[],
  intakeEvents: readonly IntakeEventRowForReport[],
  timeZone: string,
): AdministrationLedger {
  const histories = new Map(
    medications
      .filter((m) => !plansDiffer(m.schedules))
      .map((m) => [m.id, reportDoseHistory(m, timeZone)]),
  );
  const doseOf = (medicationId: string, takenAt: Date) => {
    const step = histories.get(medicationId)?.at(takenAt);
    return step ? { value: step.doseValue, unit: step.doseUnit } : null;
  };

  const all: NonNullable<DoctorReportData["medicationAdministrations"]> = [];
  for (const event of intakeEvents) {
    const isTaken = event.takenAt !== null;
    if (!isTaken && !event.skipped) continue;
    const written = isTaken ? event.doseTaken?.trim() || null : null;
    const effectiveAt = isTaken ? (event.takenAt as Date) : event.scheduledFor;
    const dose = !isTaken
      ? null
      : written
        ? structuredDose(written)
        : doseOf(event.medication.id, effectiveAt);
    all.push({
      medicationName: event.medication.name,
      effectiveAt: effectiveAt.toISOString(),
      status: isTaken ? "completed" : "not-done",
      doseText: written,
      dose,
      injectionSite: event.injectionSite ?? null,
      atcCode: event.medication.atcCode ?? null,
      rxNormCode: event.medication.rxNormCode ?? null,
      deliveryForm: event.medication.deliveryForm
        ? shownDeliveryForm({
            deliveryForm: event.medication.deliveryForm,
            appliedToSkin: event.medication.appliedToSkin,
          })
        : null,
    });
  }

  // `intakeEvents` is ordered `scheduledFor: asc`, so the most-recent acted
  // rows are at the tail; keep the last N and flag the trim so the narrative
  // can disclose it. The omitted rows are the OLDEST in the window — recent
  // adherence is preserved intact. The cap is a coarse safety ceiling against
  // a pathological multi-year, many-medication export.
  const cap = resolveMaxMedicationAdministrations(
    process.env.FHIR_MAX_MEDICATION_ADMINISTRATIONS,
  );
  const total = all.length;
  const truncated = total > cap;
  const administrations = truncated ? all.slice(total - cap) : all;
  return {
    administrations,
    truncation: truncated ? { total, included: administrations.length } : null,
  };
}

/**
 * The GLP-1 therapy block: current dose, dose history, last injection, the
 * weight delta over the window, and side-effect tallies.
 *
 * `moodTagRows` is empty unless the MOOD leaf was selected — the aggregator
 * does not read mood entries otherwise — so the side-effect tally collapses to
 * nothing rather than being computed from data the owner withheld.
 */
export function buildGlp1Block(params: {
  medications: readonly MedicationRowForReport[];
  window: { lastDay: Date; timeZone: string };
  compliance: Record<string, DoctorReportCompliance>;
  weightSeries: ReadonlyArray<{ value: number; measuredAt: string }>;
  moodTagRows: ReadonlyArray<{ tags: string | null }>;
  /**
   * The ones no longer taken at the window's end (`stoppedMedications`): they
   * keep their dose history and have no current dose.
   */
  stopped: ReturnType<typeof stoppedMedications>;
}): DoctorReportData["glp1"] {
  const glp1Meds = params.medications.filter(
    (m) => m.treatmentClass === "GLP1",
  );
  if (glp1Meds.length === 0) return null;

  const weightStartKg = params.weightSeries[0]?.value ?? null;
  const weightEndKg =
    params.weightSeries[params.weightSeries.length - 1]?.value ?? null;
  const weightDeltaKg =
    weightStartKg !== null && weightEndKg !== null
      ? Math.round((weightEndKg - weightStartKg) * 10) / 10
      : null;

  // Tallied by catalogue KEY, in every language the app ships. The tally used
  // to match the stored label against an English/German word list, so a
  // clinician reading a French, Spanish, Italian or Polish patient's report
  // saw "no side effects logged" over a record that had them. A tag outside
  // the catalogue is still never counted — a free-text mood tag must not
  // reach a doctor as an invented symptom.
  // The caller passes the rows only when the selection holds the mood leaf and
  // the side-effect leaf: neither name alone announces this count.
  const sideEffectCounts = new Map<Glp1SideEffectTag, number>();
  for (const row of params.moodTagRows) {
    for (const tag of matchGlp1SideEffectTags(row.tags).matched) {
      sideEffectCounts.set(tag, (sideEffectCounts.get(tag) ?? 0) + 1);
    }
  }

  return {
    medications: glp1Meds.map((m) => {
      const latest = reportDoseHistory(m, params.window.timeZone).on(
        dateOnlyKey(params.window.lastDay),
      );
      const lastIntake = m.intakeEvents[0] ?? null;
      const comp = params.compliance[m.id] ?? {
        taken: 0,
        total: 0,
        skipped: 0,
        missed: 0,
      };
      return {
        name: m.name,
        currentDose:
          latest && !params.stopped.has(m.id)
            ? {
                value: latest.doseValue,
                unit: latest.doseUnit,
                since: latest.effectiveFrom.toISOString(),
              }
            : null,
        ...params.stopped.get(m.id),
        doseHistory: m.doseChanges.map((dc) => ({
          value: dc.doseValue,
          unit: dc.doseUnit,
          effectiveFrom: dc.effectiveFrom.toISOString(),
          note: readNote(dc.noteEncrypted, dc.note),
        })),
        lastInjection:
          lastIntake && lastIntake.takenAt
            ? {
                date: lastIntake.takenAt.toISOString(),
                site: lastIntake.injectionSite,
              }
            : null,
        compliance: { taken: comp.taken, total: comp.total },
      };
    }),
    weightStartKg,
    weightEndKg,
    weightDeltaKg,
    sideEffects: Array.from(sideEffectCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count })),
  };
}
