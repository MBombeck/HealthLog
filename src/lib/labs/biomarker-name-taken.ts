import { HttpError } from "@/lib/api-errors";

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

/** A guarded marker still occupies its unique name, including in a preview. */
export function markerNameTaken(
  index: MarkerIndex,
  rawName: string,
  reading: MarkerReading,
): boolean {
  const name = rawName.trim();
  return index.markers.some(
    (marker) => marker.name === name && !canAutoMatchMarker(marker, reading),
  );
}
