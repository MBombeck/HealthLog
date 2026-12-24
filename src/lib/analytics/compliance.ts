/**
 * Medication compliance calculations.
 *
 * Every figure is a count over the rows of one dose ledger
 * (`medications/scheduling/expected-ledger.ts`): what the plan expected, and
 * what came of it.
 *
 * This file is a thin barrel. The implementation lives in focused modules
 * under `./compliance/` — split along the original internal seams so the
 * most-changed business path is editable one concern at a time:
 *
 *   - `compliance/types.ts`       shared shapes, selects, context builders
 *   - `compliance/adapters.ts`    canonical-engine adapters (internal)
 *   - `compliance/dose-status.ts` per-dose window model + cadence family
 *   - `compliance/windows.ts`     the compliance-window ladder
 *   - `compliance/cycle.ts`       open-cycle (current dose) descriptor
 *   - `compliance/ledger.ts`      dose-history ledger tally + per-day rates
 *   - `compliance/streaks.ts`     the day streak over the same ledger
 *   - `compliance/display.ts`     two-row display, calculateCompliance, bundle
 */

export * from "./compliance/types";
export * from "./compliance/dose-status";
export * from "./compliance/windows";
export * from "./compliance/cycle";
export * from "./compliance/ledger";
export * from "./compliance/display";
