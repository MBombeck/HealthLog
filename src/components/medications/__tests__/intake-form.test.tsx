/**
 * The one intake form. The medications page, the dose history and the
 * capture sheet render the same fields, and the form says where a dose will
 * count before it is saved instead of asking afterwards. The slots it offers
 * are the chosen day's open slots in the server's dose ledger, so a weekly
 * medication's off day offers none and a taken slot is not offered again.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canWriteDomain: () => true,
    canManageDomain: () => true,
  }),
  useActiveRecordName: () => null,
}));

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { useIntakeDaySlots } from "@/components/medications/intake-form/use-intake-day-slots";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";
import { instantFieldValue } from "@/lib/tz/instant-field";
import {
  IntakeFormFields,
  intakeWriteOf,
  useIntakeFormState,
  type IntakeFormMedication,
} from "@/components/medications/intake-form/intake-form";
import {
  attributeIntake,
  classifyTake,
  slotForTake,
  openSlotsOf,
  slotFieldsOf,
  slotsForTake,
  type DayLedgerRow,
  type DaySlot,
} from "@/components/medications/intake-form/slot-attribution";

/** A slot on 2026-06-01 at `hm`, read in the suite's zone. */
function slot(hm: string): DaySlot {
  return { slotHm: hm, instant: new Date(`2026-06-01T${hm}`) };
}

describe("openSlotsOf", () => {
  const window = {
    dayStart: new Date("2026-06-01T00:00:00Z"),
    dayEnd: new Date("2026-06-02T00:00:00Z"),
  };

  it("keeps the day's open slot rows and drops taken, skipped and ad-hoc rows", () => {
    const rows: DayLedgerRow[] = [
      {
        kind: "slot",
        at: "2026-06-01T19:00:00Z",
        timeOfDay: "19:00",
        state: "upcoming",
      },
      {
        kind: "slot",
        at: "2026-06-01T07:00:00Z",
        timeOfDay: "07:00",
        state: "taken",
      },
      {
        kind: "slot",
        at: "2026-06-01T12:00:00Z",
        timeOfDay: "12:00",
        state: "skipped",
      },
      {
        kind: "slot",
        at: "2026-06-01T09:00:00Z",
        timeOfDay: "09:00",
        state: "missed",
      },
      {
        kind: "ad_hoc",
        at: "2026-06-01T10:00:00Z",
        timeOfDay: null,
        state: null,
      },
      {
        kind: "slot",
        at: "2026-06-02T00:00:00Z",
        timeOfDay: "00:00",
        state: "upcoming",
      },
    ];
    // The next day's midnight dose is within reach of a take before it.
    expect(openSlotsOf({ rows }, window).map((s) => s.slotHm)).toEqual([
      "09:00",
      "19:00",
      "00:00",
    ]);
  });

  it("offers the day's slots from before the medication was added (#2279)", () => {
    const ledger = {
      rows: [],
      earlierSlots: [
        { at: "2026-06-01T07:00:00Z", timeOfDay: "07:00" },
        { at: "2026-05-31T07:00:00Z", timeOfDay: "07:00" },
      ],
    };
    const slots = openSlotsOf(ledger, window);
    expect(slots.map((s) => s.slotHm)).toEqual(["07:00"]);
    expect(
      attributeIntake({
        takenAt: "2026-06-01T07:10:00Z",
        slots,
        skipped: false,
        countNear: true,
      }).kind,
    ).toBe("slot");
  });
});

describe("a take across midnight (#2279)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const dayOf = (key: string) => {
    const dayStart = new Date(`${key}T00:00:00Z`);
    return { dayStart, dayEnd: new Date(dayStart.getTime() + DAY) };
  };
  const row = (at: string, state: string): DayLedgerRow => ({
    kind: "slot",
    at,
    timeOfDay: at.slice(11, 16),
    state,
  });
  const decide = (
    takenAt: string,
    rows: DayLedgerRow[],
    over: { skipped?: boolean } = {},
  ) => {
    const day = dayOf(takenAt.slice(0, 10));
    const slots = slotsForTake(openSlotsOf({ rows }, day), day, takenAt);
    return attributeIntake({
      takenAt,
      slots,
      skipped: over.skipped ?? false,
      countNear: true,
    });
  };

  it("answers the evening before just after midnight", () => {
    const rows = [
      row("2026-06-01T23:30:00Z", "missed"),
      row("2026-06-02T23:30:00Z", "upcoming"),
    ];
    expect(slotFieldsOf(decide("2026-06-02T00:10:00Z", rows))).toEqual({
      scheduledFor: "2026-06-01T23:30:00.000Z",
    });
  });

  it("answers the next day's midnight dose just before it", () => {
    const rows = [
      row("2026-06-01T00:00:00Z", "taken"),
      row("2026-06-02T00:00:00Z", "upcoming"),
    ];
    expect(slotFieldsOf(decide("2026-06-01T23:50:00Z", rows))).toEqual({
      scheduledFor: "2026-06-02T00:00:00.000Z",
    });
  });

  it("never offers an evening dose again that has its answer", () => {
    const rows = [
      row("2026-06-01T23:30:00Z", "taken"),
      row("2026-06-02T23:30:00Z", "upcoming"),
    ];
    expect(decide("2026-06-02T00:10:00Z", rows)).toEqual({
      kind: "extra",
      nearSlot: null,
    });
  });

  it("does not skip last night's dose at noon", () => {
    const rows = [row("2026-06-01T23:30:00Z", "missed")];
    expect(decide("2026-06-02T12:00:00Z", rows, { skipped: true })).toEqual({
      kind: "none",
    });
    expect(
      decide("2026-06-02T00:10:00Z", rows, { skipped: true }),
    ).toMatchObject({ kind: "skip", slot: { slotHm: "23:30" } });
  });
});

describe("the form's pick, shared with the card and the apps", () => {
  const pick = (
    times: string[],
    at: string,
    skipped: boolean,
    earlier: string[] = [],
    missedAfter?: string,
    wantDay = false,
  ) => {
    const day = {
      dayStart: new Date("2026-06-02T00:00:00Z"),
      dayEnd: new Date("2026-06-03T00:00:00Z"),
    };
    // A leading "-" is the day before.
    const instantOf = (t: string) =>
      t.startsWith("-")
        ? `2026-06-01T${t.slice(1)}:00Z`
        : `2026-06-02T${t}:00Z`;
    const ledger = {
      rows: times.map((t): DayLedgerRow => ({
        kind: "slot",
        at: instantOf(t),
        timeOfDay: t.slice(-5),
        state: "missed",
        ...(missedAfter && { missedAfter: instantOf(missedAfter) }),
      })),
      earlierSlots: earlier.map((t) => ({ at: instantOf(t), timeOfDay: t })),
      addedAt: instantOf("16:00"),
    };
    const takenAt = instantOf(at);
    const slots = slotsForTake(openSlotsOf(ledger, day, takenAt), day, takenAt);
    const a = attributeIntake({ takenAt, slots, skipped, countNear: true });
    if (!("slot" in a)) return a.kind;
    return wantDay ? a.slot.instant.toISOString().slice(0, 10) : a.slot.slotHm;
  };

  it.each([
    [["-22:00", "08:00"], "07:30", "08:00"],
    [["08:00", "12:00"], "10:30", "08:00"],
    [["08:00", "12:00"], "11:05", "12:00"],
    [["08:00", "18:00"], "12:30", "08:00"],
    [["08:00", "18:00"], "13:30", "08:00"],
    [["08:00", "18:00"], "14:30", "08:00"],
    [["08:00", "18:00"], "16:30", "08:00"],
    [["08:00", "18:00"], "17:05", "18:00"],
    // 08:00 answered.
    [["18:00"], "14:30", "18:00"],
    [["08:00", "14:00"], "12:30", "08:00"],
    [["08:00", "14:00"], "13:05", "14:00"],
    [["08:00", "20:00"], "14:30", "08:00"],
    [["-23:30", "23:30"], "00:10", "23:30"],
  ])("%s at %s answers %s, taken or skipped", (times, at, expected) => {
    expect(pick(times, at, false)).toBe(expected);
    expect(pick(times, at, true)).toBe(expected);
  });

  // Last evening's dose goes first only while it could still be taken at the
  // typed time: [slots], at, its `missedAfter`, answer. Every row reads missed
  // by now, whatever the time says.
  it.each([
    [["-23:00", "07:00"], "05:00", "05:00", "23:00"],
    [["-23:00", "07:00"], "05:00", "03:00", "07:00"],
    [["-23:00", "23:00"], "04:30", "03:00", "23:00"],
    [["-23:30", "06:00"], "00:10", "03:30", "23:30"],
    // Own windows, 21:00 to 23:59 and 21:00 to 21:10.
    [["-21:00", "07:00"], "01:30", "02:59", "21:00"],
    [["-21:00", "06:00"], "00:45", "00:10", "06:00"],
  ])("%s at %s, missed after %s: %s", (times, at, missedAfter, expected) => {
    const lastEvening = times[0] === `-${expected}`;
    for (const skipped of [false, true]) {
      expect(pick(times, at, skipped, [], missedAfter)).toBe(expected);
      const day = pick(times, at, skipped, [], missedAfter, true);
      expect(day).toBe(lastEvening ? "2026-06-01" : "2026-06-02");
    }
  });

  it("skips no dose more than six hours ahead", () => {
    expect(pick(["21:15"], "10:20", true)).toBe("none");
    expect(pick(["21:15"], "10:20", false)).toBe("extra");
    expect(pick(["21:15"], "15:15", true)).toBe("21:15");
  });

  // Added at 16:00: [regular], [from before], at, answer.
  it.each([
    [["18:00"], ["08:00"], "16:05", "18:00"],
    [["18:00"], ["12:00"], "12:05", "12:00"],
    [["18:00"], ["08:00"], "14:30", "08:00"],
    [[], ["08:00"], "16:05", "08:00"],
    [["23:30"], ["08:00"], "16:05", "08:00"],
  ])(
    "%s, before it was added %s, at %s: %s",
    (times, earlier, at, expected) => {
      expect(pick(times, at, false, earlier)).toBe(expected);
      expect(pick(times, at, true, earlier)).toBe(expected);
    },
  );
});

describe("slotForTake / classifyTake", () => {
  it("finds the open slot behind the take with the gap in minutes", () => {
    const near = slotForTake("2026-06-01T08:30", [
      slot("07:00"),
      slot("19:00"),
    ]);
    expect(near?.slotHm).toBe("07:00");
    expect(near?.gapMinutes).toBe(90);
  });

  it("returns null for a day without an open slot", () => {
    expect(slotForTake("2026-06-01T08:30", [])).toBeNull();
  });

  it("classifies exact, near and extra takes", () => {
    expect(classifyTake(slotForTake("2026-06-01T07:30", [slot("07:00")]))).toBe(
      "exact",
    );
    expect(classifyTake(slotForTake("2026-06-01T09:00", [slot("07:00")]))).toBe(
      "near",
    );
    expect(classifyTake(slotForTake("2026-06-01T12:00", [slot("19:00")]))).toBe(
      "extra",
    );
    // Behind the take it is that dose however late, as on the server.
    expect(classifyTake(slotForTake("2026-06-01T14:00", [slot("07:00")]))).toBe(
      "near",
    );
    expect(classifyTake(null)).toBe("extra");
  });
});

describe("a form opened from one dose", () => {
  const morning = slot("08:00");
  const evening = slot("21:15");
  const decide = (at: string, chosen: DaySlot, skipped: boolean) =>
    attributeIntake({
      takenAt: `2026-06-01T${at}`,
      slots: [morning, evening],
      skipped,
      countNear: true,
      chosen,
    });

  it("skips that dose, however far ahead", () => {
    expect(decide("10:20", evening, true)).toMatchObject({
      kind: "skip",
      slot: { slotHm: "21:15" },
    });
  });

  it("takes that dose over another, up to six hours ahead of it", () => {
    expect(decide("15:15", evening, false)).toMatchObject({
      kind: "late",
      early: true,
      slot: { slotHm: "21:15" },
    });
    expect(slotFieldsOf(decide("15:14", evening, false))).toEqual({
      extraDose: true,
    });
    expect(decide("21:10", morning, false)).toMatchObject({
      kind: "late",
      slot: { slotHm: "08:00" },
    });
  });
});

describe("attributeIntake", () => {
  it("binds a take in the window to its slot", () => {
    const a = attributeIntake({
      takenAt: "2026-06-01T07:20",
      slots: [slot("07:00")],
      skipped: false,
      countNear: true,
    });
    expect(a.kind).toBe("slot");
    expect(Object.keys(slotFieldsOf(a))).toEqual(["scheduledFor"]);
  });

  it("pins a near take to the slot as late, unless switched off", () => {
    const late = attributeIntake({
      takenAt: "2026-06-01T09:30",
      slots: [slot("07:00")],
      skipped: false,
      countNear: true,
    });
    expect(late.kind).toBe("late");
    expect(Object.keys(slotFieldsOf(late))).toEqual(["forceSlotInstant"]);
    const extra = attributeIntake({
      takenAt: "2026-06-01T09:30",
      slots: [slot("07:00")],
      skipped: false,
      countNear: false,
    });
    expect(extra.kind).toBe("extra");
    // Said, not left unnamed: the server would bind an unnamed take within
    // six hours of a slot to it, and the form said "extra dose".
    expect(slotFieldsOf(extra)).toEqual({ extraDose: true });
  });

  it("measures early and late takes alike, by the server's six-hour reach", () => {
    const early = attributeIntake({
      takenAt: "2026-06-01T14:00",
      slots: [slot("19:00")],
      skipped: false,
      countNear: true,
    });
    expect(early).toMatchObject({ kind: "late", early: true });
    expect(Object.keys(slotFieldsOf(early))).toEqual(["forceSlotInstant"]);
    const far = attributeIntake({
      takenAt: "2026-06-01T12:30",
      slots: [slot("19:00")],
      skipped: false,
      countNear: true,
    });
    expect(far.kind).toBe("extra");
  });

  it("names the slot a skip skips", () => {
    const a = attributeIntake({
      takenAt: "2026-06-01T18:00",
      slots: [slot("07:00"), slot("19:00")],
      skipped: true,
      countNear: true,
    });
    expect(a.kind).toBe("skip");
    expect(a.kind === "skip" && a.slot.slotHm).toBe("19:00");
  });
});

const MED: IntakeFormMedication = {
  id: "m1",
  name: "Ramipril",
  dose: "5 mg",
  schedules: [{ dose: null }],
};

/** The day ledger the form reads, as the server sends it. */
type Ledger = { rows: DayLedgerRow[] } | "error" | "loading";

/** 09:00 in the profile's zone. */
const SLOT_0900: DayLedgerRow = {
  kind: "slot",
  at: "2026-06-01T07:00:00.000Z",
  timeOfDay: "09:00",
  state: "due",
};

function clientWith(takenAt: string, ledger: Ledger, medId = MED.id) {
  const client = new QueryClient({
    // A failed read stays failed on mount, as it does after its retries.
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  });
  const key = queryKeys.medicationDoseHistoryDay(
    medId,
    userDayKey(new Date(takenAt), DEFAULT_TIMEZONE),
    DEFAULT_TIMEZONE,
  );
  if (ledger === "error") {
    client
      .getQueryCache()
      .build(client, { queryKey: key })
      .setState({ status: "error", error: new Error("boom") });
  } else if (ledger !== "loading") {
    client.setQueryData(key, ledger);
  }
  return client;
}

interface HarnessProps {
  takenAt: string;
  picker?: boolean;
  medication?: IntakeFormMedication;
  initialSlotAt?: string;
  initialOutcome?: "taken" | "skipped";
}

function Harness({
  takenAt,
  picker,
  medication = MED,
  initialSlotAt,
  initialOutcome,
}: HarnessProps) {
  const form = useIntakeFormState({
    medication,
    initialTakenAt: instantFieldValue(takenAt, DEFAULT_TIMEZONE),
    initialSlotAt,
    initialOutcome,
  });
  const write = intakeWriteOf(form);
  return (
    <>
      <IntakeFormFields
        form={form}
        medication={medication}
        medications={picker ? [medication] : undefined}
        onMedicationChange={picker ? () => {} : undefined}
        idPrefix="t"
        maxTakenAt="2030-01-01T00:00"
      />
      <output
        data-write-skipped={write.skipped}
        data-can-save={form.canSave}
        data-write-scheduled-for={write.scheduledFor ?? ""}
        data-write-force-slot={write.forceSlotInstant ?? ""}
        data-write-dose={write.doseTaken ?? "as configured"}
      />
    </>
  );
}

/** The slot fields the form would send, read off the harness's output. */
function writeOf(html: string): {
  scheduledFor?: string;
  forceSlotInstant?: string;
} {
  const attr = (name: string) =>
    html.match(new RegExp(`${name}="([^"]*)"`))?.[1] || undefined;
  return {
    scheduledFor: attr("data-write-scheduled-for"),
    forceSlotInstant: attr("data-write-force-slot"),
  };
}

function render(props: HarnessProps, ledger: Ledger = { rows: [SLOT_0900] }) {
  return renderToStaticMarkup(
    <QueryClientProvider
      client={clientWith(props.takenAt, ledger, props.medication?.id)}
    >
      <I18nProvider initialLocale="en">
        <Harness {...props} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("IntakeFormFields", () => {
  it("opens on skipped when a card's skip opened it, naming the slot", () => {
    const html = render({
      takenAt: "2026-06-01T05:10:00.000Z",
      initialOutcome: "skipped",
    });
    expect(html).toContain('data-write-skipped="true"');
    expect(writeOf(html).scheduledFor).toBe("2026-06-01T07:00:00.000Z");
  });

  it.each([
    ["no open dose", { rows: [{ ...SLOT_0900, state: "taken" }] }],
    ["no dose at all", { rows: [] }],
  ])("keeps a card's skip a skip on a day with %s", (_day, ledger) => {
    const html = render(
      { takenAt: "2026-06-01T09:00:00.000Z", initialOutcome: "skipped" },
      ledger,
    );
    // It used to turn into "taken" by itself and save an extra dose.
    expect(html).toContain('data-write-skipped="true"');
    expect(html).toContain('data-can-save="false"');
    expect(html).toContain('data-slot="intake-form-outcome"');
    expect(html).toContain("No open dose found to skip");
  });

  describe("the dose it starts on", () => {
    // Monday a whole tablet, Tuesday half a one, both at 09:00.
    const split: IntakeFormMedication = {
      ...MED,
      dose: "1 tablets",
      schedules: [
        { dose: "1 tablets", unitsPerDose: 1 },
        { dose: "0.5 tablets", unitsPerDose: 0.5 },
      ],
    };
    const formOn = (slotDose: DayLedgerRow["slotDose"]) =>
      render(
        { takenAt: "2026-06-01T07:10:00.000Z", medication: split },
        { rows: [{ ...SLOT_0900, slotDose }] },
      );
    const NONE = {
      dose: null,
      units: null,
      unit: null,
      differs: true,
      ambiguous: false,
    };

    it("is the amount of the slot, not of the first plan at its time", () => {
      expect(
        formOn({ ...NONE, dose: "0.5 tablets", units: 0.5, unit: "tablets" }),
      ).toContain('data-seed="½ tablet"');
    });

    it("is the count where the slot has one and no text", () => {
      expect(formOn({ ...NONE, units: 2, unit: "tablets" })).toContain(
        'data-seed="2 tablets"',
      );
    });

    it("is empty with a word on why when the amount cannot be named", () => {
      const differs = formOn(NONE);
      expect(differs).toContain('data-seed=""');
      expect(differs).toContain("Different amount than usual, see the plan");
      const ambiguous = formOn({ ...NONE, ambiguous: true });
      expect(ambiguous).toContain('data-seed=""');
      expect(ambiguous).toContain("Amount unclear, see the plan");
    });

    it("points to the plan when the slot's amount is not known", () => {
      const html = formOn(null);
      expect(html).toContain('data-seed=""');
      expect(html).toContain("Different amount than usual, see the plan");
    });

    it("is what a dose on no slot is booked with", () => {
      const asNeeded = {
        dose: "2 tablets",
        unitsPerDose: 2,
        scheduleType: "PRN" as const,
      };
      const extra = (schedules: IntakeFormMedication["schedules"]) =>
        render(
          {
            takenAt: "2026-06-01T07:10:00.000Z",
            medication: { ...split, unitsPerDose: 1, schedules },
          },
          { rows: [] },
        );
      expect(extra([asNeeded])).toContain('data-seed="2 tablets"');
      expect(extra([{ dose: "3 tablets", unitsPerDose: 3 }])).toContain(
        'data-seed="1 tablet"',
      );
    });

    it("points to the plan when the day's slots cannot be read", () => {
      const html = render(
        {
          takenAt: "2026-06-01T07:10:00.000Z",
          medication: {
            ...split,
            unitsPerDose: 1,
            schedules: [{ dose: "2 tablets", unitsPerDose: 2 }],
          },
        },
        "error",
      );
      expect(html).toContain('data-seed=""');
      expect(html).toContain("Amount unclear, see the plan");
    });

    it("waits for the day's slots before it names a plan's amount", () => {
      const html = render(
        { takenAt: "2026-06-01T07:10:00.000Z", medication: split },
        "loading",
      );
      expect(html).toContain('data-seed=""');
    });
  });

  it("writes the untouched amount the way it is stored", () => {
    const writes = (dose: string) =>
      render({
        takenAt: "2026-06-01T12:00",
        medication: { ...MED, dose, schedules: [] },
      });
    expect(writes("10 mg")).toContain('data-write-dose="10 mg"');
    // Shown as "1 tablet", stored under the unit's key.
    expect(writes("1 tablets")).toContain('data-write-dose="1 tablets"');
  });

  it("starts the dose in words and writes no untouched application", () => {
    const html = render({
      takenAt: "2026-06-01T12:00",
      medication: { ...MED, dose: "1 applications", schedules: [] },
    });
    expect(html).toContain('value="1 application"');
    expect(html).toContain('data-write-dose="as configured"');
  });

  it("shows the same fields everywhere: outcome, time, dose, where it counts", () => {
    const html = render({ takenAt: "2026-06-01T07:10", picker: true });
    for (const slot of [
      "intake-form-medication",
      "intake-form-outcome",
      "intake-form-dose",
      "intake-form-counts-for",
    ]) {
      expect(html).toContain(`data-slot="${slot}"`);
    }
    expect(html).toContain(">Time<");
    expect(html).toContain("Counts for the 09:00 AM dose");
  });

  it("calls a take on no dose an extra one only beside a plan", () => {
    const line = (medication: IntakeFormMedication) =>
      render({ takenAt: "2026-06-01T07:10:00.000Z", medication }, { rows: [] });
    const extra = "Extra dose, doesn&#x27;t count toward adherence.";
    expect(line(MED)).toContain(extra);
    for (const asNeeded of [
      { ...MED, schedules: [{ dose: null, scheduleType: "PRN" as const }] },
      { ...MED, asNeeded: true },
      { ...MED, schedules: [] },
    ]) {
      expect(line(asNeeded)).not.toContain(extra);
      expect(line(asNeeded)).toContain("Does not count toward adherence.");
    }
  });

  it("drops the picker when opened from one medication", () => {
    const html = render({ takenAt: "2026-06-01T07:10" });
    expect(html).not.toContain('data-slot="intake-form-medication"');
    expect(html).toContain('data-slot="intake-form-dose"');
  });

  it("offers the switch for a take near a slot and says it counts as late", () => {
    const html = render({ takenAt: "2026-06-01T09:30" });
    expect(html).toContain('data-slot="intake-form-count-near"');
    expect(html).toContain('data-kind="late"');
    // The switch names the dose; the line under it does not say it again.
    expect(html).toContain(">Counts as late.<");
    expect(writeOf(html).forceSlotInstant).toBe(SLOT_0900.at);
  });

  it("names the dose instead of pinning it where every take counts", () => {
    const rolling = { ...MED, schedules: [{ rollingIntervalDays: 7 }] };
    const html = render({ takenAt: "2026-06-01T09:30", medication: rolling });
    expect(html).toContain('data-kind="late"');
    expect(writeOf(html)).toEqual({ scheduledFor: SLOT_0900.at });
  });

  it("does not say an extra dose is left out where every take counts", () => {
    const said = "count toward adherence.";
    const takenAt = "2026-06-01T09:30";
    const rolling = { ...MED, schedules: [{ rollingIntervalDays: 7 }] };
    expect(render({ takenAt }, { rows: [] })).toContain(said);
    expect(
      render({ takenAt, medication: rolling }, { rows: [] }),
    ).not.toContain(said);
  });
});

describe("IntakeFormFields naming the day of a dose", () => {
  const eveningBefore: DayLedgerRow = {
    kind: "slot",
    // 23:30 on 1 June in the profile's zone.
    at: "2026-06-01T21:30:00.000Z",
    timeOfDay: "23:30",
    state: "missed",
  };

  it("adds the date when the dose lies on another day than the chosen time", () => {
    // 00:10 on 2 June.
    const html = render(
      { takenAt: "2026-06-01T22:10:00.000Z" },
      { rows: [eveningBefore] },
    );
    expect(html).toContain("Counts for the 06/01/2026, 11:30 PM dose.");
  });

  it("names day and time by the clock of the typed time in a record kept in another zone", () => {
    // 23:50 on 2 June here; the 23:30 dose in New York is 05:30 on 3 June.
    const html = render(
      { takenAt: "2026-06-02T21:50:00.000Z" },
      {
        rows: [
          {
            kind: "slot",
            at: "2026-06-03T03:30:00.000Z",
            timeOfDay: "23:30",
            state: "upcoming",
          },
        ],
      },
    );
    expect(html).toContain("06/03/2026, 05:30 AM");
    expect(html).not.toContain("11:30 PM");
  });

  it("offers no skip when the only open dose is far ahead", () => {
    // 10:20 with 21:15 to come.
    const html = render(
      { takenAt: "2026-06-01T08:20:00.000Z" },
      {
        rows: [
          {
            kind: "slot",
            at: "2026-06-01T19:15:00.000Z",
            timeOfDay: "21:15",
            state: "upcoming",
          },
        ],
      },
    );
    expect(html).toContain('data-kind="extra"');
    expect(html).not.toContain('data-slot="intake-form-outcome"');
  });

  it("offers the skip of the dose the form was opened from, tomorrow's too", () => {
    const tomorrow = "2026-06-02T19:15:00.000Z";
    const props = {
      takenAt: "2026-06-01T08:20:00.000Z",
      initialSlotAt: tomorrow,
    };
    const client = clientWith(props.takenAt, { rows: [] });
    client.setQueryData(
      queryKeys.medicationDoseHistoryDay(
        MED.id,
        "2026-06-02",
        DEFAULT_TIMEZONE,
      ),
      {
        rows: [
          {
            kind: "slot",
            at: tomorrow,
            timeOfDay: "21:15",
            state: "upcoming",
          },
        ],
      },
    );
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en">
          <Harness {...props} />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain('data-slot="intake-form-outcome"');
    // A take now is no early take of tomorrow's dose.
    expect(html).toContain('data-kind="extra"');
  });

  it("names the dose it was opened from, also one the ledger does not list", () => {
    // Half past ten, opened from a dose due at ten; 09:00 is open as well.
    const props = {
      takenAt: "2026-06-01T08:30:00.000Z",
      initialSlotAt: "2026-06-01T08:00:00.000Z",
    };
    const ledgers: Ledger[] = [{ rows: [SLOT_0900] }, "error"];
    for (const ledger of ledgers) {
      expect(writeOf(render(props, ledger))).toEqual({
        scheduledFor: props.initialSlotAt,
      });
    }
  });

  it("reads the day in the zone the open form holds", () => {
    const timeZone = "America/New_York";
    const takenAt = "2026-06-02T03:40:00.000Z";
    const client = new QueryClient();
    client.setQueryData(
      queryKeys.medicationDoseHistoryDay("m1", "2026-06-01", timeZone),
      { rows: [{ ...eveningBefore, at: "2026-06-02T03:30:00.000Z" }] },
    );
    function Probe() {
      const { status, slots } = useIntakeDaySlots({
        medicationId: "m1",
        takenAt,
        timeZone,
      });
      return `${status} ${slots.map((s) => s.slotHm).join()}`;
    }
    expect(
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    ).toBe("ready 23:30");
  });

  it("names the time alone on the chosen day", () => {
    const html = render(
      { takenAt: "2026-06-01T21:20:00.000Z" },
      { rows: [eveningBefore] },
    );
    expect(html).toContain("Counts for the 11:30 PM dose.");
  });
});

describe("IntakeFormFields injection site (#1784)", () => {
  it("offers exactly the sites the server resolved for the medication", () => {
    const html = render({
      takenAt: "2026-06-01T07:10",
      medication: {
        ...MED,
        offeredInjectionSites: ["ABDOMEN_LEFT", "THIGH_RIGHT"],
      },
    });
    expect(html).toContain('data-slot="intake-form-injection-site"');
    expect(html).toContain(">Injection site<");
    const options = [...html.matchAll(/<option value="([A-Z_]+)"/g)].map(
      (m) => m[1],
    );
    expect(options).toEqual(["ABDOMEN_LEFT", "THIGH_RIGHT"]);
  });

  it("has no site field when the medication offers none", () => {
    for (const offeredInjectionSites of [undefined, null, []]) {
      const html = render({
        takenAt: "2026-06-01T07:10",
        medication: { ...MED, offeredInjectionSites },
      });
      expect(html).not.toContain('data-slot="intake-form-injection-site"');
    }
  });
});

describe("IntakeFormFields on a weekly medication", () => {
  const WEEKLY: IntakeFormMedication = {
    ...MED,
    id: "weekly",
    schedules: [{ dose: null }],
  };
  // Monday 2026-06-01 is the dose day; Tuesday is not.
  const MONDAY_SLOT: DayLedgerRow = {
    kind: "slot",
    at: "2026-06-01T08:00:00.000Z",
    timeOfDay: "08:00",
    state: "overdue",
  };

  it("offers no slot on an off day: a late take is an extra dose without a forced slot", () => {
    const html = render(
      { takenAt: "2026-06-02T10:30", medication: WEEKLY },
      { rows: [] },
    );
    expect(html).toContain('data-kind="extra"');
    expect(html).toContain('data-slots="ready"');
    expect(html).not.toContain('data-slot="intake-form-count-near"');
    expect(html).not.toContain('data-slot="intake-form-outcome"');
    const write = writeOf(html);
    expect(write.forceSlotInstant).toBeUndefined();
    expect(write.scheduledFor).toBeUndefined();
  });

  it("offers the day's slot on a dose day", () => {
    const html = render(
      { takenAt: "2026-06-01T10:30", medication: WEEKLY },
      { rows: [MONDAY_SLOT] },
    );
    expect(html).toContain('data-kind="late"');
    expect(html).toContain('data-slot="intake-form-outcome"');
    expect(writeOf(html).forceSlotInstant).toBe(MONDAY_SLOT.at);
  });

  it("does not offer a slot already taken", () => {
    const html = render(
      { takenAt: "2026-06-01T10:30", medication: WEEKLY },
      {
        rows: [
          { ...MONDAY_SLOT, state: "taken" },
          { kind: "ad_hoc", at: "2026-06-01T07:55:00.000Z", timeOfDay: null },
        ],
      },
    );
    expect(html).toContain('data-kind="extra"');
    expect(html).not.toContain('data-slot="intake-form-count-near"');
    expect(writeOf(html).forceSlotInstant).toBeUndefined();
  });

  it("offers no slot while the day's ledger loads", () => {
    const html = render(
      { takenAt: "2026-06-01T08:05", medication: WEEKLY },
      "loading",
    );
    expect(html).toContain('data-kind="pending"');
    expect(html).toContain('data-slots="loading"');
    const write = writeOf(html);
    expect(write.scheduledFor).toBeUndefined();
    expect(write.forceSlotInstant).toBeUndefined();
  });

  it("falls back to an extra dose and says so when the ledger read fails", () => {
    const html = render(
      { takenAt: "2026-06-01T08:05", medication: WEEKLY },
      "error",
    );
    expect(html).toContain('data-kind="extra"');
    expect(html).toContain('data-slots="error"');
    expect(html).toContain("Could not read that day&#x27;s schedule");
    const write = writeOf(html);
    expect(write.scheduledFor).toBeUndefined();
    expect(write.forceSlotInstant).toBeUndefined();
  });
});
