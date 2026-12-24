/**
 * The medication's free-standing extras in the wizard: the person's own note
 * (#1371) and the official leaflet link they saved (#1430).
 *
 * Neither shapes the schedule. The body names a value only when there is one;
 * an edit compares it with the one it opened with (`buildEditBody`).
 */

/** The draft fields, on `WizardPayload`. */
export interface WizardExtras {
  /** #1371 — the medication's own note; empty = none. */
  note: string;
  /** #1430 — the saved leaflet link; empty = none. */
  leafletUrl: string;
}

/** The request fields, on `CreateMedicationBody`. */
export interface ExtrasBody {
  /** #1371 — trimmed; sent only when set. */
  note?: string;
  /** #1430 — trimmed; sent only when set. */
  leafletUrl?: string;
}

/** The stored values, on `MedicationPayload`. */
export interface ExtrasInitial {
  /** #1371 — the person's own note; null or absent = none. */
  note?: string | null;
  /** #1430 — the saved leaflet link; null or absent = none. */
  leafletUrl?: string | null;
}

export const EMPTY_EXTRAS: WizardExtras = { note: "", leafletUrl: "" };

export function hydrateExtras(initial: ExtrasInitial): WizardExtras {
  return {
    note: initial.note ?? "",
    leafletUrl: initial.leafletUrl ?? "",
  };
}

export function extrasBody(committed: WizardExtras): ExtrasBody {
  const note = committed.note.trim();
  const leafletUrl = committed.leafletUrl.trim();
  return { ...(note && { note }), ...(leafletUrl && { leafletUrl }) };
}
