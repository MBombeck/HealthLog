/**
 * Editing a medication on the web keeps what the person did not touch.
 *
 * `PUT /api/medications/{id}` replaces the whole schedule list, so a field an
 * editor leaves out is gone: a rename turned an as-needed slot into a daily
 * one, dropped a cyclic phase, the reminder window and the units per time.
 * Each case takes a stored row that uses its fields, sends it through an
 * editor and through the server's own normalisation, and compares columns.
 * The field list comes from the write schema: a field added there fails here
 * until a stored row carries it.
 *
 * Mutation checks, run: dropping `unitsPerDose` from `scheduleInputFrom`
 * (which no longer compiles either), dropping the stored entry or `NO_PLAN` in
 * `encodeScheduleDraft`, emitting drafts without a mode, reading as-needed
 * slots as an as-needed medication, hydrating `startsOn` or the unit from the empty
 * wizard, leaving `endsOn` out of `CLEARABLE`, and pinning `endsOn` when
 * "one-time" is picked each turn a case red.
 */
import { describe, expect, it } from "vitest";

import type { MedicationDetailSnapshot } from "@/components/medications/detail/medication-detail-tabs";
import { snapshotToWizardPayload } from "@/components/medications/detail/snapshot-wizard-payload";
import { encodeCadence } from "@/components/medications/scheduling/cadence-picker";
import { scheduleBody } from "@/components/medications/scheduling/schedule-times-editor";
import { rowPick } from "@/components/medications/wizard/steps/step5-cadence";
import {
  addSchedule,
  buildCreateBody,
  buildEditBody,
  cadenceLineFor,
  commitActiveDraft,
  firstInvalidIndex,
  hydrateWizardPayload,
  progressIndices,
  removeSchedule,
  setActiveSchedule,
  stepBlocker,
  type WizardPayload,
} from "@/components/medications/wizard/wizard-payload";
import { serializeScheduleRecurrence } from "@/lib/medication-schedule";
import {
  scheduleInputFrom,
  type ScheduleInput,
  type StoredSchedule,
} from "@/lib/medications/schedule-input";
import { normaliseSchedules } from "@/lib/medications/update-medication/schedule-normalise";
import {
  scheduleSchema,
  updateMedicationSchema,
} from "@/lib/validations/medication";

type Row = StoredSchedule & { id: string };

/** Stored rows that between them use every field; the kinds exclude each other. */
const ROWS: Record<string, Row> = {
  "as needed": {
    id: "prn",
    windowStart: "09:00",
    windowEnd: "21:00",
    label: "Rescue",
    dose: "2 puffs",
    unitsPerDose: 0.5,
    daysOfWeek: null,
    timesOfDay: ["09:00"],
    rrule: null,
    rollingIntervalDays: null,
    reminderGraceMinutes: 45,
    scheduleType: "PRN",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
  },
  cyclic: {
    id: "cyc",
    windowStart: "06:00",
    windowEnd: "12:00",
    label: "Morning",
    dose: "1 tablet",
    unitsPerDose: 1.5,
    daysOfWeek: "1,3",
    timesOfDay: ["08:00"],
    rrule: "FREQ=WEEKLY;BYDAY=WE,MO",
    rollingIntervalDays: null,
    reminderGraceMinutes: 90,
    scheduleType: "CYCLIC",
    cyclicOnWeeks: 3,
    cyclicOffWeeks: 1,
    doseWindows: [{ timeOfDay: "08:00", start: "06:00", end: "11:00" }],
  },
  rolling: {
    id: "roll",
    windowStart: "08:00",
    windowEnd: "09:00",
    label: null,
    dose: null,
    unitsPerDose: 2,
    daysOfWeek: null,
    timesOfDay: ["08:00"],
    rrule: null,
    rollingIntervalDays: 10,
    reminderGraceMinutes: 120,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
  },
  // A row from before the rule column: its rhythm is the weekday pair alone.
  "weekday pair": {
    id: "pair",
    windowStart: "07:00",
    windowEnd: "10:00",
    label: null,
    dose: null,
    unitsPerDose: null,
    daysOfWeek: serializeScheduleRecurrence({
      daysOfWeek: [1, 3],
      intervalWeeks: 2,
    }),
    timesOfDay: ["08:00"],
    rrule: null,
    rollingIntervalDays: null,
    reminderGraceMinutes: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
  },
  ...Object.fromEntries(
    [
      "FREQ=DAILY;INTERVAL=2",
      "FREQ=MONTHLY;BYMONTHDAY=-1",
      "FREQ=MONTHLY;BYMONTHDAY=1,15",
      "FREQ=WEEKLY;BYDAY=MO;COUNT=6",
      "FREQ=YEARLY;INTERVAL=2;BYMONTH=3;BYMONTHDAY=1",
    ].map((rrule) => [
      rrule,
      {
        id: rrule,
        windowStart: "08:00",
        windowEnd: "20:00",
        label: null,
        dose: null,
        unitsPerDose: 0.25,
        daysOfWeek: null,
        timesOfDay: ["08:00", "20:00"],
        rrule,
        rollingIntervalDays: null,
        reminderGraceMinutes: 30,
        scheduleType: "SCHEDULED",
        cyclicOnWeeks: null,
        cyclicOffWeeks: null,
        doseWindows: null,
      },
    ]),
  ),
};
const CASES = Object.entries(ROWS);

/** The columns the server writes for a `schedules` entry. */
function stored(input: ScheduleInput): Omit<Row, "id"> {
  const [row] = normaliseSchedules([scheduleSchema.parse(input)], false)!;
  return {
    unitsPerDose: null,
    rrule: null,
    rollingIntervalDays: null,
    reminderGraceMinutes: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
    ...row.createData,
  };
}

function columns(row: Row): Omit<Row, "id"> {
  const { id: _id, ...rest } = row;
  return rest;
}

function medication(
  overrides: Partial<MedicationDetailSnapshot> = {},
): MedicationDetailSnapshot {
  return {
    id: "m1",
    name: "Ramipril",
    dose: "5 mg",
    category: "BLOOD_PRESSURE",
    treatmentClass: "GENERIC",
    deliveryForm: "ORAL",
    dosesPerUnit: 28,
    unitsPerDose: 1,
    active: true,
    notificationsEnabled: true,
    pausedAt: null,
    startsOn: "2026-01-01T00:00:00.000Z",
    endsOn: "2026-12-31T00:00:00.000Z",
    schedules: [ROWS.cyclic],
    ...overrides,
  };
}

function open(overrides?: Partial<MedicationDetailSnapshot>): WizardPayload {
  return hydrateWizardPayload(snapshotToWizardPayload(medication(overrides)));
}

/** What a save sends, as the update schema reads it. */
function save(seed: WizardPayload, change: Partial<WizardPayload>) {
  const body = buildEditBody(seed, { ...seed, ...change });
  expect(updateMedicationSchema.safeParse(body).error).toBeUndefined();
  return body;
}

describe("the stored schedule as a write", () => {
  it("covers every field the write schema takes", () => {
    const used = new Set(
      Object.values(ROWS).flatMap((row) => Object.keys(scheduleInputFrom(row))),
    );
    expect([...used].sort()).toEqual(Object.keys(scheduleSchema.shape).sort());
  });

  it.each(CASES)("writes back the same row: %s", (_, row) => {
    expect(stored(scheduleInputFrom(row))).toEqual(columns(row));
  });

  it.each(CASES)("keeps it in the times editor: %s", (_, row) => {
    const body = scheduleBody(row, {
      timesOfDay: row.timesOfDay ?? [],
      doseWindows: row.doseWindows ?? [],
    });
    expect(stored(body)).toEqual({
      ...columns(row),
      doseWindows: row.doseWindows ?? [],
    });
  });

  it.each(CASES)("another time keeps the plan's own amount: %s", (_, row) => {
    const body = scheduleBody(row, { timesOfDay: ["10:15"], doseWindows: [] });
    expect(stored(body)).toMatchObject({
      timesOfDay: ["10:15"],
      dose: row.dose,
      unitsPerDose: row.unitsPerDose,
      label: row.label,
    });
  });
});

describe("the wizard on an edit", () => {
  it.each(CASES)("a rename sends the name alone: %s", (_, row) => {
    const seed = open({ schedules: [row, ROWS.rolling] });
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
  });

  it("a rename leaves a lone as-needed slot in place", () => {
    const seed = open({ schedules: [ROWS["as needed"]] });
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
  });

  it("keeps an as-needed plan's own amount whatever the medication is filed as", () => {
    const prn = ROWS["as needed"];
    for (const asNeeded of [false, true]) {
      const seed = open({ asNeeded, schedules: [prn] });
      expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
    }
    // An edit that does write the plan carries the amount along.
    const seed = open({ schedules: [prn] });
    const body = save(seed, { timesOfDay: ["10:00"] });
    expect(body.schedules!.map(stored)).toMatchObject([
      { scheduleType: "PRN", dose: "2 puffs", unitsPerDose: 0.5 },
    ]);
  });

  it("keeps two plans counted from the last dose as two", () => {
    const rolling = ROWS.rolling;
    const pair: Row[] = [
      { ...rolling, id: "a", dose: "1 tablet", unitsPerDose: 1 },
      { ...rolling, id: "b", dose: "2 tablets", rollingIntervalDays: 21 },
    ];
    const seed = open({ schedules: pair });
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });

    // Each of them edited in turn; the other comes back as it was.
    for (const [index, other] of [
      [0, 1],
      [1, 0],
    ] as const) {
      const active = setActiveSchedule(seed, index);
      const body = save(seed, { ...active, timesOfDay: ["10:00"] });
      const rows = body.schedules!.map(stored);
      expect(rows).toHaveLength(2);
      expect(rows[other]).toEqual(columns(pair[other]!));
      expect(rows[index]).toMatchObject({
        timesOfDay: ["10:00"],
        dose: pair[index]!.dose,
        unitsPerDose: pair[index]!.unitsPerDose,
        rollingIntervalDays: pair[index]!.rollingIntervalDays,
      });
    }
  });

  it("saves a change to a plan of as-needed slots alone, as slots", () => {
    const prn = ROWS["as needed"];
    const seed = open({
      schedules: [prn, { ...prn, id: "b", dose: "1 puff" }],
    });
    const body = save(seed, removeSchedule(seed, 1));
    expect(body).not.toHaveProperty("asNeeded");
    expect(body.schedules!.map(stored)).toEqual([columns(prn)]);
  });

  it("keeps an as-needed slot when the scheduled one beside it is removed", () => {
    const prn = ROWS["as needed"];
    const seed = open({ schedules: [prn, ROWS.rolling] });
    const body = save(seed, removeSchedule(seed, 1));
    expect(body).not.toHaveProperty("asNeeded");
    expect(body.schedules!.map(stored)).toEqual([columns(prn)]);
  });

  it("an interval from the last dose takes the first of several times", () => {
    const seed = open({ schedules: [ROWS["FREQ=DAILY;INTERVAL=2"]] });
    const picked = { ...seed, ...rowPick("rolling", seed) };
    expect(save(seed, picked).schedules![0].timesOfDay).toEqual(["08:00"]);
    // The other time is still there for another rhythm.
    expect(
      save(seed, { ...picked, ...rowPick("daily", picked) }).schedules![0]
        .timesOfDay,
    ).toEqual(["08:00", "20:00"]);
  });

  it("saves the first plan of a medication that has none, preset time and all", () => {
    const seed = open({ schedules: [] });
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
    const body = save(seed, rowPick("daily", seed));
    expect(body.schedules).toMatchObject([
      { rrule: "FREQ=DAILY", timesOfDay: ["08:00"] },
    ]);
    expect(save(seed, rowPick("asNeeded", seed))).toEqual({
      asNeeded: true,
      trackIntake: true,
    });
  });

  it.each(CASES)("another time keeps the rest: %s", (_, row) => {
    const seed = open({ schedules: [row, { ...ROWS.rolling, id: "other" }] });
    const body = save(seed, { timesOfDay: ["10:00"] });
    expect(body.schedules).toHaveLength(2);
    expect(stored(body.schedules![0])).toEqual({
      ...columns(row),
      timesOfDay: ["10:00"],
      windowStart: "10:00",
      windowEnd: "11:00",
      doseWindows: null,
    });
    expect(stored(body.schedules![1])).toEqual(columns(ROWS.rolling));
  });

  it("another rhythm replaces the stored rule and keeps the cyclic phase", () => {
    const seed = open();
    const body = save(seed, rowPick("daily", seed));
    expect(stored(body.schedules![0])).toEqual({
      ...columns(ROWS.cyclic),
      daysOfWeek: null,
      rrule: "FREQ=DAILY",
    });
  });

  it("as needed takes the rhythm and the phase off", () => {
    const seed = open({ schedules: [ROWS.cyclic, ROWS.rolling] });
    const body = save(seed, rowPick("asNeeded", seed));
    expect(stored(body.schedules![0])).toMatchObject({
      scheduleType: "PRN",
      rrule: null,
      cyclicOnWeeks: null,
      cyclicOffWeeks: null,
      unitsPerDose: 1.5,
      reminderGraceMinutes: 90,
    });
  });

  it("says a rule its own cadences cannot, and skips the empty detail step", () => {
    const t = (key: string, params?: Record<string, string | number>) =>
      `${key}${JSON.stringify(params ?? {})}`;
    const everyOther = open({ schedules: [ROWS["FREQ=DAILY;INTERVAL=2"]] });
    expect(cadenceLineFor(everyOther, t)).toBe(
      'measurementReminders.cadence.everyNDays{"days":2}',
    );
    expect(progressIndices(everyOther.mode, everyOther.cadence.kind)).toEqual([
      1, 2, 3, 4, 5, 7, 8,
    ]);
    const monthEnd = open({ schedules: [ROWS["FREQ=MONTHLY;BYMONTHDAY=-1"]] });
    expect(cadenceLineFor(monthEnd, t)).toBe(
      "measurementReminders.cadence.custom{}",
    );
  });

  it("names the plan's tracking with it, so a record keeps the new schedule", () => {
    const seed = open({ trackIntake: false });
    expect(save(seed, { timesOfDay: ["10:00"] }).trackIntake).toBe(false);
  });

  it("a one-time dose's new time sends no rhythm", () => {
    const seed = open({
      oneShot: true,
      endsOn: "2026-01-01T00:00:00.000Z",
      // An app that edits the time alone leaves the server's daily default.
      schedules: [
        { ...ROWS.rolling, rollingIntervalDays: null, rrule: "FREQ=DAILY" },
      ],
    });
    const body = save(seed, { timesOfDay: ["10:00"] });
    expect(body.schedules![0].rrule).toBeUndefined();
  });

  it("a new schedule does not start with another one's intake window", () => {
    const added = addSchedule(open());
    expect(added.doseWindows).toEqual([]);
    const back = removeSchedule(commitActiveDraft(added), 1);
    expect(back.doseWindows).toEqual(ROWS.cyclic.doseWindows);
  });

  it("opening another schedule from the review is not a change", () => {
    const seed = open({ schedules: [ROWS.cyclic, ROWS.rolling] });
    const second = setActiveSchedule(commitActiveDraft(seed), 1);
    expect(buildEditBody(seed, second)).toEqual({});
  });
});

describe("a cleared field is cleared", () => {
  it("sends null for the end date, the pack size, the note and the link", () => {
    const seed = open({
      note: "With food",
      leafletUrl: "https://example.org/a",
    });
    expect(
      save(seed, { endsOn: null, dosesPerUnit: "", note: " ", leafletUrl: "" }),
    ).toEqual({
      endsOn: null,
      dosesPerUnit: null,
      note: null,
      leafletUrl: null,
    });
  });

  it("empties the allowed injection sites with the switch", () => {
    const seed = open({
      deliveryForm: "INJECTION",
      trackInjectionSites: true,
      allowedInjectionSites: ["ABDOMEN_LEFT"],
    });
    expect(
      save(seed, { trackInjectionSites: false, allowedInjectionSites: [] }),
    ).toEqual({ trackInjectionSites: false, allowedInjectionSites: [] });
  });

  it("never sends null on a create", () => {
    const body = buildCreateBody({ ...open(), endsOn: null, dosesPerUnit: "" });
    expect(Object.values(body)).not.toContain(null);
  });
});

describe("no invented values", () => {
  it("leaves an unset start date and a dose without a unit as they are", () => {
    const seed = open({ startsOn: null, dose: "1", endsOn: null });
    expect(seed.startsOn).toBeNull();
    expect(seed.doseUnit).toBe("");
    const path = progressIndices(seed.mode, seed.cadence.kind);
    expect(firstInvalidIndex(seed, path, 0)).toBe(path.length);
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
    expect(save(seed, { doseAmount: "2" })).toEqual({ dose: "2" });
  });

  it("asks for no plan and no amount the stored medication does not have", () => {
    const t = (key: string) => key;
    const seed = open({ schedules: [], dose: "One tablet" });
    const pathOf = (p: WizardPayload) =>
      progressIndices(p.mode, p.cadence.kind, p.optional?.plan);
    // No times step: a time without a plan would not be saved.
    expect(pathOf(seed)).toEqual([1, 2, 3, 4, 5, 8]);
    expect(firstInvalidIndex(seed, pathOf(seed), 0)).toBe(6);
    expect(cadenceLineFor(seed, t)).toBe(
      "medications.detail.cadence.noSchedule",
    );
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
    // Emptied, or with a second schedule begun, the steps ask again.
    expect(stepBlocker({ ...seed, doseUnit: "" }, 3)).not.toBeNull();
    expect(stepBlocker(addSchedule(seed), 5)).not.toBeNull();
    expect(stepBlocker({ ...open(), doseAmount: "" }, 3)).not.toBeNull();
  });

  it("keeps a unit this build does not know, and leaves the dose out of a save", () => {
    const seed = open({ dose: "2 lozenges" });
    expect(seed).toMatchObject({ doseAmount: "2", doseUnit: "lozenges" });
    expect(stepBlocker(seed, 3)).toBeNull();
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
    expect(save(seed, { doseAmount: "3" })).toMatchObject({
      dose: "3 lozenges",
    });
  });

  it("a new unit beside a dose in words asks for the amount", () => {
    const seed = open({ dose: "As directed" });
    expect(stepBlocker(seed, 3)).toBeNull();
    // Left at that, the save would send "mg" in place of the words.
    const picked = { ...seed, doseUnit: "mg" };
    expect(stepBlocker(picked, 3)).toBe("medications.wizard.blocked.amount");
    expect(stepBlocker({ ...picked, doseAmount: "5" }, 3)).toBeNull();
  });

  it("still asks a one-time dose for its date", () => {
    const seed = open({ startsOn: null });
    const oneTime = { ...seed, ...rowPick("oneShot", seed) };
    expect(stepBlocker(oneTime, 8)).toBe("medications.wizard.blocked.start");
  });
});

describe("one-time and back", () => {
  it.each(["daily", "asNeeded"] as const)(
    "%s after one-time keeps the end the person chose, or none",
    (row) => {
      const seed = open();
      const oneTime = { ...seed, ...rowPick("oneShot", seed) };
      expect(buildCreateBody(oneTime).endsOn).toBe("2026-01-01");
      const back = { ...oneTime, ...rowPick(row, oneTime) };
      expect(buildCreateBody(back).endsOn).toBe("2026-12-31");
      const noEnd = { ...oneTime, endsOn: null };
      expect(
        buildCreateBody({ ...noEnd, ...rowPick(row, noEnd) }).endsOn,
      ).toBeUndefined();
    },
  );

  it("a start moved behind the unused end does not hold the step", () => {
    const seed = open();
    const oneTime = {
      ...seed,
      ...rowPick("oneShot", seed),
      startsOn: new Date(Date.UTC(2027, 1, 1)),
    };
    expect(stepBlocker(oneTime, 4)).toBeNull();
    expect(stepBlocker(oneTime, 8)).toBeNull();
  });

  it("a one-time dose stored without a schedule row is one, and stops being one", () => {
    const seed = open({
      oneShot: true,
      endsOn: "2026-01-01T00:00:00.000Z",
      schedules: [],
    });
    expect(seed.mode).toBe("oneShot");
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
    const daily = { ...rowPick("daily", seed), timesOfDay: ["08:00"] };
    expect(save(seed, daily)).toMatchObject({
      oneShot: false,
      endsOn: null,
      schedules: [{ rrule: "FREQ=DAILY", timesOfDay: ["08:00"] }],
    });
  });

  it("a pending one-time dose can be renamed without a date", () => {
    const seed = open({ oneShot: true, startsOn: null, endsOn: null });
    const path = progressIndices(seed.mode, seed.cadence.kind);
    expect(firstInvalidIndex(seed, path, 0)).toBe(path.length);
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
  });

  it("a stored one-time dose made daily loses its one-day end", () => {
    const seed = open({
      oneShot: true,
      endsOn: "2026-01-01T00:00:00.000Z",
      schedules: [{ ...ROWS.rolling, rollingIntervalDays: null }],
    });
    expect(seed.cadence).toEqual(encodeCadence("oneShot", seed.subControls));
    expect(save(seed, { name: "Renamed" })).toEqual({ name: "Renamed" });
    const body = save(seed, rowPick("daily", seed));
    expect(body).toMatchObject({ oneShot: false, endsOn: null });
    expect(body.schedules![0].rrule).toBe("FREQ=DAILY");
  });
});
