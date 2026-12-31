/** The answer of `GET /api/medications/{id}/merge`, for the page. */
import type { MergeCandidate, MergePreview } from "./merge";
import type { MergedMedication } from "./separate";

export interface MergeView {
  /** The medication's own dose, to read beside the one picked. */
  dose: string;
  candidates: MergeCandidate[];
  suggestedId: string | null;
  /** Deleting this medication deletes it too, separable or not. */
  merged: MergedMedication | null;
  preview: MergePreview | null;
}
