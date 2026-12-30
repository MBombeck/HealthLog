/**
 * Closed enum allow-lists for the cycle restore. The backup schema is
 * `.passthrough()`, so a malformed enum value would otherwise crash deep in
 * `create()`. The few enum columns are guarded up-front (mirrors the
 * measurement-type guard in the restore route). Unknown values are coerced to
 * null rather than failing the whole restore: a single drifted field
 * shouldn't strand the rest.
 */
import {
  MeasurementSource,
  type CervicalMucus,
  type CervixFirmness,
  type CervixOpening,
  type CervixPosition,
  type ContraceptiveKind,
  type CycleTrackingGoal,
  type FlowLevel,
  type HomeTestResult,
  type OvulationTest,
  type SecondarySymptom,
} from "@/generated/prisma/client";

export const FLOW_LEVELS = new Set<FlowLevel>([
  "NONE",
  "SPOTTING",
  "LIGHT",
  "MEDIUM",
  "HEAVY",
]);
export const OVULATION_TESTS = new Set<OvulationTest>([
  "NEGATIVE",
  "POSITIVE_LH_SURGE",
  "ESTROGEN_SURGE",
  "INDETERMINATE",
]);
export const CERVICAL_MUCUS = new Set<CervicalMucus>([
  "DRY",
  "STICKY",
  "CREAMY",
  "WATERY",
  "EGG_WHITE",
]);
export const SECONDARY_SYMPTOMS = new Set<SecondarySymptom>([
  "MUCUS",
  "CERVIX",
]);
export const CERVIX_POSITIONS = new Set<CervixPosition>(["LOW", "HIGH"]);
export const CERVIX_FIRMNESSES = new Set<CervixFirmness>(["FIRM", "SOFT"]);
export const CERVIX_OPENINGS = new Set<CervixOpening>(["CLOSED", "OPEN"]);
export const HOME_TESTS = new Set<HomeTestResult>([
  "NEGATIVE",
  "POSITIVE",
  "INDETERMINATE",
]);
export const CONTRACEPTIVES = new Set<ContraceptiveKind>([
  "NONE",
  "UNSPECIFIED",
  "IMPLANT",
  "INJECTION",
  "IUD",
  "INTRAVAGINAL_RING",
  "ORAL",
  "PATCH",
  "EMERGENCY",
]);
// The enum itself, not a list beside it: a source left out of a list came
// back as the person's own day, and its sync was locked out of it for good.
export const CYCLE_SOURCES: ReadonlySet<MeasurementSource> = new Set(
  Object.values(MeasurementSource),
);
export const CYCLE_GOALS = new Set<CycleTrackingGoal>([
  "GENERAL_HEALTH",
  "AVOID_PREGNANCY",
  "TRYING_TO_CONCEIVE",
  "PERIMENOPAUSE",
  "OFF",
]);

/**
 * A symptom severity is the 1-4 Likert the log-day sheet writes, or nothing.
 *
 * Anything else — a value from a hand-edited file, a wider scale some later
 * release might use, a null — reads as "not rated". It is dropped rather than
 * clamped or rounded into range, because a severity nobody recorded is absent,
 * and inventing a 1 or a 4 for it would be a guess printed next to the person's
 * own numbers. It never fails the restore: refusing the whole file over one
 * unfamiliar intensity would cost far more than the intensity does.
 */
export function severityOrNull(
  value: number | null | undefined,
): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 4
    ? value
    : null;
}

export function enumOrNull<T extends string>(
  value: string | null | undefined,
  allow: ReadonlySet<T>,
): T | null {
  return value != null && (allow as ReadonlySet<string>).has(value)
    ? (value as T)
    : null;
}

/**
 * The profile's instants as the file holds them; an older file lacks some.
 * The deletion mark is the account's own, not the file's: a client reads a
 * later one as "the deletion went through", and a restore is no deletion.
 */
export function restoredProfileInstants(
  p: {
    dataDeletedAt?: string | null;
    createdAt?: string;
    updatedAt?: string;
  },
  dataDeletionMark: Date | null,
) {
  return {
    dataDeletionMark,
    dataDeletedAt: p.dataDeletedAt ? new Date(p.dataDeletedAt) : null,
    ...(p.createdAt ? { createdAt: new Date(p.createdAt) } : {}),
    ...(p.updatedAt ? { updatedAt: new Date(p.updatedAt) } : {}),
  };
}
