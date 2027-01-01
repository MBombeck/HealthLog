/**
 * Which fields of a cycle day Apple Health filled.
 *
 * A day is one row per date, and the person and Apple Health both write to
 * it. What the person entered, only the person changes or deletes; Apple
 * Health fills what is empty and takes back what it filled. So the day keeps
 * a mark for each field a sample filled, for each one the person emptied
 * after a sample had filled it, and one that says the sample was there at
 * all, which is how a sample finds its day again once the day is the person's
 * and no longer carries its `externalId`.
 *
 * The marks stand in `hcRecordRefs` beside those of Health Connect
 * (`health-connect-details.ts`) and hide the field's name for the same reason:
 * one of the fields is sealed, and naming it here would say its value.
 */
import { hashToken } from "@/lib/auth/hmac";
import { decrypt } from "@/lib/crypto";
import { toCycleDayLogDTO, type DayLogWithLinks } from "@/lib/cycle/dto";

/** Every field of a day a sample can fill, with what it holds when empty. */
export const DAY_FIELD_EMPTY = {
  flow: null,
  intermenstrualBleeding: false,
  basalBodyTempC: null,
  temperatureExcluded: false,
  ovulationTest: null,
  cervicalMucus: null,
  cervixPosition: null,
  cervixFirmness: null,
  cervixOpening: null,
  sexualActivity: false,
  protectedSex: null,
  pregnancyTest: null,
  progesteroneTest: null,
  contraceptive: null,
  note: null,
} as const;

export type DayField = keyof typeof DAY_FIELD_EMPTY;
export const DAY_FIELDS = Object.keys(DAY_FIELD_EMPTY) as DayField[];

export type DayValues = Record<DayField, unknown>;

/** The fields that `sensitiveEncrypted` seals. */
export const SEALED_FIELDS: readonly DayField[] = [
  "sexualActivity",
  "protectedSex",
  "pregnancyTest",
  "progesteroneTest",
  "contraceptive",
];

/** A stored value that cannot be decrypted: there, and not to be replaced. */
export const UNREADABLE = Symbol("unreadable");

function readable(sealed: string | null): boolean {
  if (sealed === null) return true;
  try {
    decrypt(sealed);
    return true;
  } catch {
    return false;
  }
}

/** The fields of a stored day, the sealed ones and the note opened. */
export function dayValues(row: DayLogWithLinks): DayValues {
  const dto = toCycleDayLogDTO(row);
  const values = Object.fromEntries(
    DAY_FIELDS.map((field) => [field, dto[field]]),
  ) as DayValues;
  if (!readable(row.sensitiveEncrypted)) {
    for (const field of SEALED_FIELDS) values[field] = UNREADABLE;
  }
  if (!readable(row.notesEncrypted)) values.note = UNREADABLE;
  return values;
}

export const isEmptyValue = (value: unknown): boolean =>
  value === null || value === undefined || value === false || value === "";

/** No mark of Health Connect starts like this: theirs are hex or a name. */
const PREFIX = "ah";
type Kind = "sample" | "filled" | "emptied";

const short = (text: string) => hashToken(text).slice(0, 16);
const sampleKey = (externalId: string) =>
  short(`apple-health-day:${externalId}`);
const keyOf = (ref: string) => ref.slice(ref.indexOf(":") + 1);
const mark = (kind: Kind, what: string, key: string) =>
  `${PREFIX}${short(`apple-health-day:${kind}:${what}:${key}`)}:${key}`;

const isAppleMark = (ref: string) => ref.startsWith(PREFIX);
const holds = (refs: readonly string[], kind: Kind, what: string) =>
  refs.some((ref) => isAppleMark(ref) && ref === mark(kind, what, keyOf(ref)));

/** The mark a day carries once sample `externalId` has reached it. */
export const sampleMark = (externalId: string): string =>
  mark("sample", "", sampleKey(externalId));

/** Whether the day's marks say which fields are Apple Health's. */
export const isMarked = (refs: readonly string[]): boolean =>
  holds(refs, "sample", "");

export const withoutAppleMarks = (refs: readonly string[]): string[] =>
  refs.filter((ref) => !isAppleMark(ref));

/** The marks left when sample `externalId` is gone, and the fields it held. */
export function withoutSample(
  refs: readonly string[],
  externalId: string,
): { refs: string[]; fields: DayField[] } {
  const key = sampleKey(externalId);
  return {
    refs: refs.filter((ref) => !isAppleMark(ref) || keyOf(ref) !== key),
    fields: DAY_FIELDS.filter((field) =>
      refs.includes(mark("filled", field, key)),
    ),
  };
}

/**
 * Whether Apple Health may write `field`: it is its own, or it is empty and
 * the person did not empty it.
 */
export function mayFill(
  refs: readonly string[],
  field: DayField,
  value: unknown,
): boolean {
  if (value === UNREADABLE) return false;
  return isEmptyValue(value)
    ? !holds(refs, "emptied", field)
    : holds(refs, "filled", field);
}

/** Whether the person took this symptom of Apple Health's off the day. */
export const symptomTakenOff = (
  refs: readonly string[],
  symptom: string,
): boolean => holds(refs, "emptied", `symptom:${symptom}`);

/** The marks after sample `externalId` wrote `written` to the day. */
export function afterSample(
  refs: readonly string[],
  externalId: string,
  written: Partial<DayValues>,
): string[] {
  const key = sampleKey(externalId);
  const next = new Set(refs).add(mark("sample", "", key));
  for (const field of DAY_FIELDS) {
    if (written[field] === undefined) continue;
    for (const ref of refs) {
      if (ref === mark("filled", field, keyOf(ref))) next.delete(ref);
    }
    if (!isEmptyValue(written[field])) next.add(mark("filled", field, key));
  }
  return [...next];
}

/**
 * The marks after the person changed the day. A field they changed is theirs;
 * one they emptied stays empty, whatever the sample sends again. Health
 * Connect's marks go, as `claimChangedDay` says. `said` are fields they spoke
 * about without changing the value: those are theirs as well.
 */
export function afterPerson(
  before: DayLogWithLinks,
  after: DayLogWithLinks,
  said: readonly DayField[] = [],
): string[] {
  const was = dayValues(before);
  const is = dayValues(after);
  const next = new Set((after.hcRecordRefs ?? []).filter(isAppleMark));
  // A day from before the marks names its sample on the row alone.
  const unmarked =
    before.source === "APPLE_HEALTH" && !isMarked([...next])
      ? before.externalId
      : null;
  if (unmarked) next.add(sampleMark(unmarked));
  const sample = [...next].find(
    (ref) => ref === mark("sample", "", keyOf(ref)),
  );
  for (const field of DAY_FIELDS) {
    if (was[field] === is[field] && !said.includes(field)) continue;
    const emptied = isEmptyValue(is[field]) && !isEmptyValue(was[field]);
    // Without a filled mark the value emptied was the person's own, typed
    // over the sample's: that stays empty as well.
    let from = sample;
    for (const ref of [...next]) {
      if (ref !== mark("filled", field, keyOf(ref))) continue;
      next.delete(ref);
      from = ref;
    }
    if (emptied && from) next.add(mark("emptied", field, keyOf(from)));
  }
  const kept = new Set((after.symptomLinks ?? []).map((l) => l.symptom.key));
  for (const link of before.symptomLinks ?? []) {
    if (!sample || link.source !== "APPLE_HEALTH") continue;
    if (kept.has(link.symptom.key)) continue;
    next.add(mark("emptied", `symptom:${link.symptom.key}`, keyOf(sample)));
  }
  return [...next];
}
