import { HttpError } from "@/lib/api-errors";

import { foldForMatch } from "@/lib/i18n/fold-for-match";

import {
  canAutoMatchMarker,
  type MarkerIndex,
  type MarkerReading,
} from "./marker-name-match";

/** Single writes return 409; batch callers report this refusal per row. */
export class BiomarkerNameTakenError extends HttpError {
  constructor() {
    super(
      409,
      "A biomarker with this name already exists",
      "labs.biomarker.duplicate",
    );
    this.name = "BiomarkerNameTakenError";
  }
}

/**
 * A guarded marker still occupies its name, including in a preview. Names
 * compare the way `resolveByOwnNames` reads them: "GLUCOSE" minted beside
 * "Glucose" would take the next number printed in capitals.
 */
export function markerNameTaken(
  index: MarkerIndex,
  rawName: string,
  reading: MarkerReading,
): boolean {
  const name = foldForMatch(rawName.trim());
  return index.markers.some(
    (marker) =>
      foldForMatch(marker.name) === name &&
      !canAutoMatchMarker(marker, reading),
  );
}
