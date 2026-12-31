/**
 * OpenAPI route table — medications. Barrel preserving the original module path.
 *
 * Part of the OpenAPI route table; aggregated in `../index.ts`.
 */
export {
  medicationResource,
  medicationDoseHistoryImportFatalReasonEnum,
} from "./schemas";
export { medicationPaths } from "./paths";
export {
  medicationIngredientPaths,
  supplementLabelExtractResult,
} from "./ingredients";
export { medicineRegistryPaths } from "./leaflet";
export { medicationMergePaths } from "./merge";
