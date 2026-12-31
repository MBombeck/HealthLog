/** The answer of `GET /api/medications/{id}/merge`, for the page. */
import type { MergeCandidate, MergePreview } from "./merge";
import type { MergedMedication } from "./separate";

export interface MergeView {
  candidates: MergeCandidate[];
  suggestedId: string | null;
  merged: MergedMedication[];
  preview: MergePreview | null;
}
