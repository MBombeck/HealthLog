import { doseOfCallback } from "@/lib/telegram-dose-button";
import { describe, it, expect } from "vitest";

import {
  DEFAULT_PHASE_CONFIG,
  type PhaseConfig,
} from "@/lib/medications/reminder-phase-config";
import {
  getPhaseKeyboard,
  getPhaseMessage,
  openingPhase,
  reminderPhaseAt,
  resolvePhaseThresholds,
  type ReminderPhaseSlot,
} from "../reminder-phases";

const at = (iso: string) => new Date(`2026-07-${iso}:00.000Z`);

/** A daily 08:00 dose on the default windows, reminders 08:00 to 09:00. */
const DAILY: ReminderPhaseSlot = {
  dueAt: at("27T07:00"),
  overdueSince: at("27T09:00"),
  missedAfter: at("27T12:00"),
  announceFrom: at("27T08:00"),
  announceUntil: at("27T09:00"),
  overdueFrom: at("27T09:00"),
  missedFrom: at("27T12:00"),
};
/** A Monday 08:00 weekly dose: due to Tuesday, overdue to Saturday. */
const WEEKLY: ReminderPhaseSlot = {
  ...DAILY,
  dueAt: at("26T08:00"),
  overdueSince: at("28T08:00"),
  missedAfter: at("31T08:00"),
  overdueFrom: at("28T08:00"),
  missedFrom: at("31T08:00"),
};

describe("reminderPhaseAt", () => {
  const phase = (
    slot: ReminderPhaseSlot,
    iso: string,
    config: Partial<PhaseConfig> = {},
    snoozedAt: Date | null = null,
  ) =>
    reminderPhaseAt(
      slot,
      { ...DEFAULT_PHASE_CONFIG, ...config },
      at(iso),
      snoozedAt,
    )?.phase ?? null;

  it("walks a daily dose along the card's own states", () => {
    expect(phase(DAILY, "27T07:45")).toBeNull();
    expect(phase(DAILY, "27T08:00")).toBe("GREEN");
    expect(phase(DAILY, "27T08:30")).toBe("YELLOW");
    expect(phase(DAILY, "27T09:15")).toBe("ORANGE");
    expect(phase(DAILY, "27T12:00")).toBe("ORANGE");
    expect(phase(DAILY, "27T12:15")).toBe("RED");
  });

  it("keeps a weekly dose due on its day and says missed only when it is", () => {
    expect(phase(WEEKLY, "26T09:00")).toBeNull();
    expect(phase(WEEKLY, "27T08:00")).toBe("GREEN");
    expect(phase(WEEKLY, "27T13:00")).toBe("YELLOW");
    expect(phase(WEEKLY, "28T08:15")).toBe("ORANGE");
    expect(phase(WEEKLY, "31T08:00")).toBe("ORANGE");
    expect(phase(WEEKLY, "31T08:15")).toBe("RED");
  });

  it("says missed for a day at most, not for every old dose", () => {
    expect(phase(DAILY, "28T11:45")).toBe("RED");
    expect(phase(DAILY, "28T12:15")).toBeNull();
  });

  it("asks again at the plan's time for a dose open a rhythm later, for a day", () => {
    // Due every four days: the 27th, then the 31st.
    const open = { ...WEEKLY, repeatAt: at("31T08:00") };
    expect(phase(open, "31T08:00")).toBe("ORANGE");
    // Past its window it is overdue on the list, and no word of missed follows.
    expect(phase(open, "31T09:00")).toBe("ORANGE");
    expect(phase({ ...open, repeatAt: at("29T08:00") }, "31T08:15")).toBeNull();
  });

  it("lets the settings delay a reminder, never move it ahead of the state", () => {
    const late = { orangeValue: 60, redValue: 240 };
    expect(phase(DAILY, "27T09:15", late)).toBeNull();
    expect(phase(DAILY, "27T10:00", late)).toBe("ORANGE");
    expect(phase(DAILY, "27T12:15", late)).toBeNull();
    expect(phase(DAILY, "27T13:00", late)).toBe("RED");
    expect(phase(DAILY, "27T10:15", { redValue: 30 })).toBe("ORANGE");
    // A reminder duration of two hours holds the overdue reminder back.
    const patient = { ...DAILY, overdueFrom: at("27T10:00") };
    expect(phase(patient, "27T09:45")).toBeNull();
    expect(phase(patient, "27T10:00")).toBe("ORANGE");
  });

  it("answers a snooze that ran out at once, in the state the dose is in", () => {
    const late = { orangeValue: 60, redValue: 240 };
    const put = at("27T08:05");
    expect(phase(DAILY, "27T09:15", late, put)).toBe("ORANGE");
    expect(phase(DAILY, "27T12:15", late, put)).toBe("RED");
    expect(
      reminderPhaseAt(DAILY, DEFAULT_PHASE_CONFIG, at("27T08:15"), put),
    ).toEqual({ phase: "GREEN", followUp: true, again: true });
    expect(
      reminderPhaseAt(DAILY, DEFAULT_PHASE_CONFIG, at("27T08:15")),
    ).toEqual({ phase: "GREEN", followUp: false, again: false });
  });

  it("answers a snooze set before the dose time, and still announces the dose once", () => {
    const after = (slot: ReminderPhaseSlot, iso: string) =>
      reminderPhaseAt(slot, DEFAULT_PHASE_CONFIG, at(iso), at("27T07:05"));
    // Due since 07:00, nothing said yet: the snooze brings the first word.
    expect(after(DAILY, "27T07:15")).toEqual({
      phase: "YELLOW",
      followUp: true,
      again: true,
    });
    // The announcement at 08:00 is the one a phone plans itself, and is
    // claimed as if there had been no snooze, on every later tick too.
    expect(after(DAILY, "27T08:00")).toEqual({
      phase: "GREEN",
      followUp: false,
      again: false,
    });
    // Held past 08:00, it comes as a follow-up: the phone's own one has rung.
    expect(after(DAILY, "27T08:15")).toEqual({
      phase: "GREEN",
      followUp: true,
      again: false,
    });
    // A window of the person's own, 07:00 to 12:00, announced from 11:00.
    const own = {
      ...DAILY,
      overdueSince: at("27T12:00"),
      missedAfter: at("27T15:00"),
      announceFrom: at("27T07:00"),
      announceUntil: at("27T12:00"),
    };
    expect(after(own, "27T08:45")?.phase).toBe("YELLOW");
  });
});

// v1.4: closes the "Locale Mixing" finding.
// Reminder messages must follow the user's stored locale, not always
// German. callback_data values are stable English identifiers and stay
// untranslated regardless of UI locale.
/** A slot whose amount is the given text. */
const amount = (dose: string) => ({
  dose,
  units: null,
  unit: null,
  differs: false,
  ambiguous: false,
});

describe("getPhaseMessage — localised", () => {
  it("uses German message + title for de locale", () => {
    const result = getPhaseMessage(
      "GREEN",
      "Ramipril",
      amount("10mg"),
      "08:00–09:00",
      45,
      "de",
    );
    expect(result.title).toBe("🟢 Fällig: Ramipril");
    expect(result.message).toContain("Das Zeitfenster endet in 45\u00a0Min.");
    expect(result.message).toContain("Ramipril");
  });

  it("uses English message + title for en locale", () => {
    const result = getPhaseMessage(
      "YELLOW",
      "Ramipril",
      amount("10mg"),
      "08:00–09:00",
      20,
      "en",
    );
    expect(result.title).toBe("🟡 Still due: Ramipril");
    expect(result.message).toContain("20\u00a0min left in the window.");
    expect(result.message).toContain("Ramipril");
  });

  it("falls back to default locale (en) for unknown / missing locale", () => {
    const result = getPhaseMessage(
      "ORANGE",
      "Aspirin",
      amount("100mg"),
      "12:00–13:00",
      -90,
      null,
    );
    expect(result.title).toBe("🟠 Overdue: Aspirin");
    expect(result.message).toContain("Overdue by 90\u00a0min.");
  });

  it("names a day-long window in hours, one period at the end", () => {
    const line = (locale: string) =>
      getPhaseMessage("GREEN", "Weekly", amount("1"), "08:00", 1440, locale)
        .message.split("\n")
        .at(-1);
    expect(line("en")).toBe("The window closes in 24\u00a0hr.");
    expect(line("de")).toBe("Das Zeitfenster endet in 24\u00a0Std.");
    expect(line("pl")).toBe("Okno zamyka się za 24\u00a0godz.");
  });

  it("RED phase template suppresses the per-message minutes count", () => {
    const result = getPhaseMessage(
      "RED",
      "Aspirin",
      amount("100mg"),
      "12:00–13:00",
      -300,
      "en",
    );
    // Missed, and a late take still counts: the message says both.
    expect(result.title).toBe("🔴 Missed: Aspirin");
    expect(result.message).toContain("still counts, as late");
    expect(result.message).not.toContain("300");
  });
});

describe("getPhaseKeyboard — localised", () => {
  it("returns German labels for de locale", () => {
    const kb = getPhaseKeyboard("YELLOW", "med-1", "de");
    const flat = kb.inline_keyboard.flat();
    expect(flat.find((b) => b.callback_data === "taken:med-1")?.text).toBe(
      "✅ Einnehmen",
    );
    // One snooze, the person's own length (default 30 min), named in the
    // label like on every other surface.
    expect(flat.find((b) => b.callback_data === "snooze:med-1:30")?.text).toBe(
      "🕐 Später erinnern (30\u00a0Min.)",
    );
    expect(flat.find((b) => b.callback_data === "skip:med-1")?.text).toBe(
      "⏭ Überspringen",
    );
  });

  it("returns English labels for en locale", () => {
    const kb = getPhaseKeyboard("YELLOW", "med-1", "en");
    const flat = kb.inline_keyboard.flat();
    expect(flat.find((b) => b.callback_data === "taken:med-1")?.text).toBe(
      "✅ Take",
    );
    expect(flat.find((b) => b.callback_data === "skip:med-1")?.text).toBe(
      "⏭ Skip",
    );
  });

  it("asks to apply a cream, not to take it", () => {
    const button = (phase: "YELLOW" | "RED") =>
      getPhaseKeyboard(phase, "med-1", "de", undefined, "TOPICAL")
        .inline_keyboard.flat()
        .find((b) => b.callback_data === "taken:med-1")?.text;
    expect(button("YELLOW")).toBe("✅ Anwenden");
    expect(button("RED")).toBe("✅ Anwenden (zählt verspätet)");
  });

  it("RED phase offers a late take and leaving the dose missed, localised", () => {
    const en = getPhaseKeyboard("RED", "med-1", "en").inline_keyboard[0];
    expect(en.find((b) => b.callback_data === "ack:med-1")?.text).toBe(
      "Leave as missed",
    );
    expect(en.find((b) => b.callback_data === "taken:med-1")?.text).toBe(
      "✅ Take (counts as late)",
    );
    expect(
      getPhaseKeyboard("RED", "med-1", "de").inline_keyboard[0].find(
        (b) => b.callback_data === "ack:med-1",
      )?.text,
    ).toBe("Als verpasst lassen");
  });

  it("callback_data values are NEVER translated (stable contract)", () => {
    for (const locale of ["de", "en", null, "fr"] as const) {
      const kb = getPhaseKeyboard("YELLOW", "med-x", locale);
      const cb = kb.inline_keyboard.flat().map((b) => b.callback_data);
      expect(cb).toContain("taken:med-x");
      expect(cb).toContain("snooze:med-x:30");
      expect(cb).toContain("skip:med-x");
    }
  });
});

describe("getPhaseKeyboard — the dose of the message", () => {
  // Telegram refuses a button with more than 64 bytes.
  const id = "0b6ef4c2-6a0e-4f0c-9a40-3a5b8f0a1c2d";
  const dose = { date: "2026-07-08", timeOfDay: "08:00" };

  it.each(["GREEN", "RED"] as const)("rides on every answer: %s", (phase) => {
    const data = getPhaseKeyboard(phase, id, "en", 240, null, dose)
      .inline_keyboard.flat()
      .map((b) => b.callback_data)
      .filter((d) => !d.startsWith("ack:"));
    expect(data.length).toBeGreaterThan(0);
    for (const d of data) {
      expect(doseOfCallback(d)).toEqual(dose);
      expect(d.split(":")[1]).toBe(id);
      expect(new TextEncoder().encode(d).length).toBeLessThanOrEqual(64);
    }
  });
});

describe("getPhaseKeyboard — the person's snooze length", () => {
  it("offers exactly one snooze, with the length the setting holds", () => {
    const flat = getPhaseKeyboard(
      "GREEN",
      "med-1",
      "en",
      45,
    ).inline_keyboard.flat();
    const snoozes = flat.filter((b) => b.callback_data.startsWith("snooze:"));
    expect(snoozes).toEqual([
      {
        text: "🕐 Remind me later (45\u00a0min)",
        callback_data: "snooze:med-1:45",
      },
    ]);
  });
});

describe("openingPhase", () => {
  it("is GREEN for a window longer than the YELLOW lead", () => {
    const t = resolvePhaseThresholds(DEFAULT_PHASE_CONFIG, 120);
    expect(openingPhase(t, 120)).toBe("GREEN");
  });

  it("is YELLOW for a point slot, which never shows GREEN", () => {
    const t = resolvePhaseThresholds(DEFAULT_PHASE_CONFIG, 0);
    expect(openingPhase(t, 0)).toBe("YELLOW");
    // The same window walked tick by tick reaches YELLOW before anything else.
    const point: ReminderPhaseSlot = {
      ...DAILY,
      dueAt: at("27T08:00"),
      overdueSince: at("27T08:00"),
      announceUntil: at("27T08:00"),
      overdueFrom: at("27T08:00"),
    };
    const first = (iso: string) =>
      reminderPhaseAt(point, DEFAULT_PHASE_CONFIG, at(iso));
    expect(first("27T07:15")).toBeNull();
    expect(first("27T07:30")).toEqual({
      phase: "YELLOW",
      followUp: false,
      again: false,
    });
  });

  it("is YELLOW when the GREEN lead is not longer than the YELLOW lead", () => {
    const t = resolvePhaseThresholds(
      { ...DEFAULT_PHASE_CONFIG, greenValue: 20, yellowValue: 30 },
      120,
    );
    expect(openingPhase(t, 120)).toBe("YELLOW");
  });
});
