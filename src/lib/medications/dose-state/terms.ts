/**
 * The words for a dose, one set for every surface.
 *
 * A dose is in one of seven states (`./resolve.ts`) and a person can do four
 * things to it. Each has exactly one message key here, and every surface
 * names a state or an action through this table: the medication card and
 * table, the detail page, the dose history, the forms, the toasts, Telegram.
 * Before this the same dose read "Take now" on the card, "upcoming" in the
 * history and "Due soon" in Telegram, and the buttons were labelled with the
 * participles the history used as states ("Taken" / "Skipped").
 *
 * Actions are verbs (take, skip, snooze, undo); states are participles or
 * adjectives (pending, due, overdue, taken, taken late, skipped, missed).
 *
 * Client-safe: no server imports.
 */
import type { DoseState, WireDoseState } from "./resolve";

export const DOSE_STATE_TERM: Record<DoseState, string> = {
  pending: "medications.dose.state.pending",
  due: "medications.dose.state.due",
  overdue: "medications.dose.state.overdue",
  missed: "medications.dose.state.missed",
  taken: "medications.dose.state.taken",
  taken_late: "medications.dose.state.takenLate",
  skipped: "medications.dose.state.skipped",
};

export const DOSE_ACTION_TERM = {
  take: "medications.dose.action.take",
  skip: "medications.dose.action.skip",
  snooze: "medications.dose.action.snooze",
  undo: "medications.dose.action.undo",
} as const;

/**
 * The words for a medication applied to the skin (#2278): a cream is applied,
 * not taken. Each entry names the message that stands in for the usual one.
 */
export const TOPICAL_TERM: Readonly<Record<string, string>> = {
  "medications.dose.action.take": "medications.topical.take",
  "medications.dose.action.takeFor": "medications.topical.takeFor",
  "medications.dose.action.takeExtra": "medications.topical.takeExtra",
  "medications.dose.action.takeExtraFor": "medications.topical.takeExtraFor",
  "medications.dose.state.taken": "medications.topical.taken",
  "medications.dose.state.takenLate": "medications.topical.takenLate",
  "medications.nextIntake": "medications.topical.next",
  "medications.lastIntake": "medications.topical.last",
  "medications.intakeToastTaken": "medications.topical.toastTaken",
  "medications.intakeToastTakenFor": "medications.topical.toastTakenFor",
  "medications.intakeToastExtra": "medications.topical.toastExtra",
  "medications.intakeAlreadyTaken": "medications.topical.alreadyTaken",
  "medications.alreadyRecorded.taken": "medications.topical.alreadyRecorded",
  "medications.intakeHistoryColTaken": "medications.topical.taken",
  "medications.detail.verlauf.markAsTaken": "medications.topical.markAsTaken",
  "medications.detail.verlauf.empty": "medications.topical.empty",
  "medications.detail.verlauf.takenAt": "medications.topical.takenAt",
  "medications.detail.overview.intake.title": "medications.topical.title",
  "medications.detail.overview.intake.asNeededCount":
    "medications.topical.asNeededCount",
  "medications.detail.overview.today.asNeededTaken":
    "medications.topical.asNeededToday",
  "medications.detail.overview.legend.taken": "medications.topical.legendTaken",
  "medications.detail.intake.edit.takenAtLabel":
    "medications.topical.takenAtLabel",
  "medicationReminders.buttonTaken": "medications.topical.button",
  "medicationReminders.buttonTakenLate": "medications.topical.buttonLate",
  "telegram.recordedAsTaken": "medications.topical.recorded",
  "notifications.sharedRecordIntake.bodyTaken":
    "medications.topical.sharedRecordApplied",
  "daily.action.logDose": "medications.topical.take",
};

/** The message key that names `key` for a medication of this delivery form. */
export function doseTermKey(
  key: string,
  deliveryForm: string | null | undefined,
): string {
  return deliveryForm === "TOPICAL" ? (TOPICAL_TERM[key] ?? key) : key;
}

/**
 * `t` with the verb of the medication it speaks about, picked from the
 * delivery form the API shows. Every surface that names a taken dose or the
 * take of one words it through this.
 */
export function doseTranslator<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  T extends (key: string, params?: any) => string,
>(t: T, deliveryForm: string | null | undefined): T {
  if (deliveryForm !== "TOPICAL") return t;
  return ((key, params) => t(doseTermKey(key, deliveryForm), params)) as T;
}

/**
 * A wire state (`upcoming|due|overdue|taken|skipped|missed` plus `takenLate`)
 * back in the resolver's vocabulary. Null for an unknown or absent state.
 */
export function doseStateFromWire(
  state: WireDoseState | string | null | undefined,
  takenLate = false,
): DoseState | null {
  switch (state) {
    case "upcoming":
      return "pending";
    case "taken":
      return takenLate ? "taken_late" : "taken";
    case "due":
    case "overdue":
    case "missed":
    case "skipped":
      return state;
    default:
      return null;
  }
}

/**
 * The state a dose-history row shows. A slot row still open ("upcoming" in
 * the ledger's own accounting) takes the resolved state the server sends with
 * it (pending, due or overdue); an off-schedule take has no state of its own.
 */
export function doseStateOfHistoryRow(row: {
  status:
    | "taken_on_time"
    | "taken_late"
    | "skipped"
    | "missed"
    | "upcoming"
    | "ad_hoc";
  state?: WireDoseState | null;
  takenLate?: boolean;
}): DoseState | null {
  switch (row.status) {
    case "taken_on_time":
      return "taken";
    case "taken_late":
      return "taken_late";
    case "skipped":
      return row.status;
    case "missed":
      // Counted as missed, and a take still answers it: the dose of a plan
      // counted from the last one is overdue until then.
      return row.state === "overdue" ? "overdue" : "missed";
    case "upcoming": {
      const resolved = doseStateFromWire(row.state, row.takenLate);
      return resolved === "due" || resolved === "overdue"
        ? resolved
        : "pending";
    }
    default:
      return null;
  }
}
