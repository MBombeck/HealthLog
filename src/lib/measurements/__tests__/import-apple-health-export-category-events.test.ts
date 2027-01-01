/**
 * Category records of an `export.xml`: an alert carries no number, only
 * `HKCategoryValueNotApplicable`, the name of its kind, or nothing. Each
 * mapped type has to come out as the row the iPhone app's batch makes of the
 * same sample.
 */
import { describe, expect, it } from "vitest";

import {
  APPLE_HEALTH_TYPE_MAP,
  mapAppleHealthEntry,
} from "@/lib/measurements/apple-health-mapping";
import { parseRecordValue } from "@/lib/measurements/import-apple-health-export-handlers";

const START = "2026-05-14 08:00:00 +0200";
const END = "2026-05-14 08:10:00 +0200";
const HK = "HKCategoryTypeIdentifier";
const NOT_APPLICABLE = "HKCategoryValueNotApplicable";

/** The row an exported value becomes, as the import reads it. */
function imported(type: string, rawValue: string | undefined) {
  const parsed = parseRecordValue(`${HK}${type}`, rawValue, START, END);
  if (!parsed) return null;
  return mapAppleHealthEntry(
    {
      hkIdentifier: `${HK}${type}`,
      unit: "",
      startDate: START,
      endDate: END,
      ...parsed,
    },
    { convertRecordUnit: true },
  );
}

/** The row the batch makes of the entry the app sends for the sample. */
function fromPhone(type: string, categoryValue: number) {
  return mapAppleHealthEntry({
    hkIdentifier: `${HK}${type}`,
    value: 1,
    unit: "event",
    startDate: "2026-05-14T06:00:00Z",
    endDate: "2026-05-14T06:10:00Z",
    categoryValue,
  });
}

const STEADINESS = "HKCategoryValueAppleWalkingSteadinessEvent";
const BLEEDING = "HKCategoryValueVaginalBleeding";

/** Every value Apple exports per mapped type, with HealthKit's integer. */
const EVENTS: Record<string, Array<[string, number]>> = {
  HighHeartRateEvent: [[NOT_APPLICABLE, 0]],
  LowHeartRateEvent: [[NOT_APPLICABLE, 0]],
  IrregularHeartRhythmEvent: [[NOT_APPLICABLE, 0]],
  SleepApneaEvent: [[NOT_APPLICABLE, 0]],
  HypertensionEvent: [[NOT_APPLICABLE, 0]],
  LowCardioFitnessEvent: [
    ["HKCategoryValueLowCardioFitnessEventLowFitness", 1],
  ],
  AppleWalkingSteadinessEvent: [
    [`${STEADINESS}InitialLow`, 1],
    [`${STEADINESS}InitialVeryLow`, 2],
    [`${STEADINESS}RepeatLow`, 3],
    [`${STEADINESS}RepeatVeryLow`, 4],
  ],
  EnvironmentalAudioExposureEvent: [
    ["HKCategoryValueEnvironmentalAudioExposureEventMomentaryLimit", 1],
  ],
  HeadphoneAudioExposureEvent: [
    ["HKCategoryValueHeadphoneAudioExposureEventSevenDayLimit", 1],
  ],
};
const STATES: Record<string, Array<[string, number]>> = {
  MenopausalState: [
    ["HKCategoryValueMenopausalStateMenopause", 1],
    ["HKCategoryValueMenopausalStatePerimenopause", 2],
    ["HKCategoryValueMenopausalStateNone", 3],
  ],
  BleedingAfterMenopause: [
    [`${BLEEDING}Unspecified`, 1],
    [`${BLEEDING}Light`, 2],
    [`${BLEEDING}Medium`, 3],
    [`${BLEEDING}Heavy`, 4],
    [`${BLEEDING}None`, 5],
  ],
};
/** Types whose reading is a duration or a tally, parsed on their own. */
const OWN_READING: Record<string, string> = {
  SleepAnalysis: "HKCategoryValueSleepAnalysisAsleepCore",
  AppleStandHour: "HKCategoryValueAppleStandHourStood",
  MindfulSession: NOT_APPLICABLE,
};

const cases = (table: typeof EVENTS) =>
  Object.entries(table).flatMap(([type, values]) =>
    values.map(([name, code]) => [type, name, code] as const),
  );

describe("category records of an Apple Health export", () => {
  it("covers every mapped category type", () => {
    const mapped = Object.keys(APPLE_HEALTH_TYPE_MAP)
      .filter((id) => id.startsWith(HK))
      .map((id) => id.slice(HK.length));
    // A newly mapped type belongs in one of the three tables, with the values
    // Apple exports for it, or its records end as unparseable.
    expect(
      [EVENTS, STATES, OWN_READING]
        .flatMap((table) => Object.keys(table))
        .sort(),
    ).toEqual(mapped.sort());
  });

  it.each([...cases(EVENTS), ...cases(STATES)])(
    "stores %s with %s as the phone does",
    (type, name, code) => {
      const row = imported(type, name);
      expect(row).not.toBeNull();
      expect(row).toEqual(fromPhone(type, code));
      expect(imported(type, String(code))).toEqual(row);
    },
  );

  it.each(Object.keys(EVENTS))("stores a %s without a value", (type) => {
    for (const raw of [undefined, "", "HKCategoryValueAddedLater"]) {
      const row = imported(type, raw);
      expect(row?.value).toBe(1);
      expect(row).toEqual(fromPhone(type, 0));
    }
  });

  it.each(Object.keys(STATES))("leaves out a %s without a state", (type) => {
    for (const raw of [undefined, "", NOT_APPLICABLE + "X"]) {
      expect(imported(type, raw)).toBeNull();
    }
  });

  it("keeps the types with a reading of their own", () => {
    for (const [type, raw] of Object.entries(OWN_READING)) {
      expect(imported(type, raw)?.value).toBe(
        type === "AppleStandHour" ? 1 : 10,
      );
    }
    expect(imported("SleepAnalysis", undefined)).toBeNull();
    expect(imported("SleepAnalysis", NOT_APPLICABLE)).toBeNull();
    expect(imported("AppleStandHour", undefined)).toBeNull();
  });
});
