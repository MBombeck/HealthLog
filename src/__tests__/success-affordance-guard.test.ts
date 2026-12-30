/**
 * The success affordance is owned by the outcome module, everywhere.
 *
 * #640 established the rule inside the import panel: a write that wrote
 * nothing must not read as a success. #650 widened it to the medication
 * intake import. This widens it to the whole component tree, because the same
 * defect had been sitting in seven more surfaces the whole time — six
 * integration cards and the lab-OCR dialog reported "success" off `res.ok`,
 * so a sync that imported nothing because every reading was refused rendered
 * a green tick and a count.
 *
 * What this asserts:
 *   1. Every `CheckCircle2` / `text-success` / `toast.success` occurrence
 *      under `src/components` is either inside the shared presentation module
 *      (`src/components/outcome/`) or pinned in `PINNED_AFFORDANCES` with an
 *      exact per-file count. A name-only allowlist would let a listed file add
 *      a SECOND, dishonest tick without anyone noticing, which is why the
 *      counts are pinned rather than the filenames.
 *   2. No pinned entry has gone stale — a file that no longer carries the
 *      marker, or no longer exists, fails here rather than rotting silently.
 *      This is the guard-of-the-guard: if the scanner ever stopped matching,
 *      every entry would go stale at once and this is what would say so.
 *   3. Every surface that reports a write routes its result line through the
 *      shared outcome module.
 *
 * HOW WEAK THIS GUARD IS, stated plainly: this is the weakest guard in the
 * release and it is not complete. It matches three literal tokens. It is
 * evadable by synonym — `text-emerald-500`, a raw checkmark glyph, an
 * `<svg>` copy of the icon, `toast(...)` with a success-looking variant, or a
 * component that wraps any of them. Nothing here proves a surface is honest;
 * it proves a surface did not reach for these three specific affordances
 * without being listed. It also says nothing about `src/app`, which is out of
 * scope by construction (the counted noise floor was measured over
 * `src/components`). Treat a green run as "the known evasions are closed",
 * not as "no surface can lie".
 *
 * Its forced failures, each watched fail before this was committed and then
 * reverted:
 *   - append `toast.success("probe")` to `src/components/ui/alert-dialog.tsx`
 *     (no entry) -> red on the first case, naming the file;
 *   - append a second `CheckCircle2` reference to
 *     `src/components/onboarding/done-screen.tsx` -> red on the second case:
 *     "CheckCircle2 pinned at 2, found 3";
 *   - append a second `text-success` literal to
 *     `src/components/settings/test-connection-button.tsx`, which is pinned at
 *     exactly 1 -> red: "text-success pinned at 1, found 2".
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { stripComments } from "./helpers/source-files";

const REPO_ROOT = join(__dirname, "..", "..");
const COMPONENT_ROOT = join(REPO_ROOT, "src", "components");

/** The tick component, the success colour token, the success toast. */
const SUCCESS_MARKERS = [
  "CheckCircle2",
  "text-success",
  "toast.success",
] as const;

type SuccessMarker = (typeof SUCCESS_MARKERS)[number];

/**
 * The one module allowed to reach for the affordance. `WrittenOutcomeLine`
 * and `toastWrittenOutcome` bind it to the `success` key of the outcome table
 * and nothing else can get at it.
 */
const PRESENTATION_DIR = "src/components/outcome/";

/**
 * Every OTHER file under `src/components` that mentions a marker, with the
 * exact number of times it does. Seeded from the tree as it stands; an entry
 * is not an endorsement, it is a record. Reducing one of these to zero is
 * always welcome — delete the entry in the same commit.
 */
const PINNED_AFFORDANCES: Record<
  string,
  Partial<Record<SuccessMarker, number>>
> = {
  // The third `text-success` is the success arm of StatusItem's tone table:
  // the two status grids used to spell the tint at every call site and now
  // name a tone instead, so the marker lives here once.
  "src/components/admin/_shared.tsx": { "text-success": 2, "toast.success": 1 },
  // v1.44: the activity calendar's per-week tick for "every weekly goal met",
  // a state of a row the person reads, not the outcome of a write.
  "src/components/activity/activity-calendar-card.tsx": { "text-success": 1 },
  // v1.42: the readiness inventory's "carries" status icon, one arm of the
  // carries / thin / empty tone table, beside its spoken status label.
  "src/components/timeline/readiness-inventory.tsx": { "text-success": 1 },
  "src/components/admin/ai-server-key-section.tsx": { "toast.success": 1 },
  "src/components/admin/app-log-preview-section.tsx": {
    CheckCircle2: 2,
    "text-success": 1,
  },
  "src/components/admin/assistant-section.tsx": { "toast.success": 1 },
  // v1.43 — the AI usage bounds: a settings save, not a write with counts.
  "src/components/admin/ai-usage-section.tsx": { "toast.success": 1 },
  // The run, the download, the upload and the finished restore, one toast each.
  "src/components/admin/backups/use-backup-actions.ts": { "toast.success": 2 },
  "src/components/admin/backups/use-backup-restores.ts": { "toast.success": 1 },
  "src/components/admin/backups/use-backup-upload.ts": { "toast.success": 1 },
  "src/components/admin/central-codex-section.tsx": { "toast.success": 2 },
  "src/components/admin/danger-zone-section.tsx": { "text-success": 1 },
  "src/components/admin/encryption-section.tsx": {
    "text-success": 1,
    "toast.success": 1,
  },
  "src/components/admin/glitchtip-section.tsx": { "toast.success": 1 },
  // Fires only when the route answered `enqueued: true`; a run already queued
  // reads as an info toast instead, and the outcome itself is the status line.
  "src/components/admin/measurement-maintenance-card.tsx": {
    "toast.success": 1,
  },
  // Fires only after the fold setting's PUT answered 200 with the stored
  // choice, which the card then shows; the same "Saved" as the admin settings.
  "src/components/admin/dense-intraday-fold-card.tsx": { "toast.success": 1 },
  // Fires only on a 202: the dry run was queued, or the method was applied.
  // The dry run's outcome itself is the status line.
  "src/components/admin/pulse-day-mean-card.tsx": {
    "toast.success": 2,
  },
  "src/components/admin/invite-tokens-section.tsx": {
    "text-success": 2,
    "toast.success": 3,
  },
  // The row's status tick and the copied-IP check, moved here with the row.
  "src/components/admin/login-overview-row.tsx": {
    CheckCircle2: 2,
    "text-success": 2,
  },
  "src/components/admin/login-overview-section.tsx": {
    "toast.success": 1,
  },
  "src/components/admin/module-availability-section.tsx": {
    "toast.success": 1,
  },
  // Reads a ledger, writes nothing: the wash marks how fresh one account's
  // off-host copy is, and the state it paints green came out of the database
  // rather than out of a request this card just made.
  "src/components/admin/offhost-backups-section.tsx": { "text-success": 1 },
  // Reads the server's verdict, writes nothing: the check and the green mark
  // say a backup signal is ok as the readiness model judged it, not that a
  // request this card made succeeded.
  // The relay card's status pill in its "Connected" tone, a state the relay
  // is in (the integration cards' badge), not the outcome of a write.
  "src/components/admin/push-relay-section.tsx": { "text-success": 1 },
  "src/components/admin/recovery-readiness-card.tsx": {
    CheckCircle2: 2,
    "text-success": 1,
  },
  // 1.49: the setup check paints the server's verdict on its own setup (keys,
  // cookies, dump, address), like the readiness card above; it writes nothing.
  "src/components/admin/setup-health-card.tsx": {
    CheckCircle2: 2,
    "text-success": 1,
  },
  "src/components/admin/recent-audit-preview.tsx": {
    CheckCircle2: 2,
    "text-success": 1,
  },
  // The delivery-health card took the test push and its per-channel result
  // with it when push moved to one place; the pins moved along.
  "src/components/admin/notification-health-card.tsx": {
    CheckCircle2: 2,
    "text-success": 2,
    "toast.success": 1,
  },
  "src/components/admin/reminders-section.tsx": {
    "text-success": 1,
    "toast.success": 1,
  },
  "src/components/admin/umami-section.tsx": { "toast.success": 1 },
  "src/components/admin/user-management-section.tsx": {
    "text-success": 2,
    "toast.success": 2,
  },
  // An undone account deletion: an account action with no row counts to
  // misreport.
  "src/components/admin/pending-deletion-controls.tsx": { "toast.success": 1 },
  "src/components/admin/version-tile-section.tsx": {
    CheckCircle2: 2,
    "text-success": 1,
  },
  "src/components/admin/web-push-vapid-section.tsx": { "toast.success": 1 },
  "src/components/charts/medication-compliance-chart.tsx": {
    "text-success": 1,
  },
  "src/components/custom-metrics/custom-metric-detail.tsx": {
    "toast.success": 1,
  },
  "src/components/custom-metrics/custom-metric-entry-form.tsx": {
    "toast.success": 1,
  },
  "src/components/custom-metrics/custom-metric-form.tsx": {
    "toast.success": 1,
  },
  "src/components/custom-metrics/custom-metric-history-list.tsx": {
    // v1.37.20 — the third success is the restore confirmation
    // behind the delete toast's Undo action.
    "toast.success": 3,
  },
  "src/components/dashboard/range-display.tsx": { "text-success": 2 },
  "src/components/documents/document-card.tsx": { "text-success": 1 },
  // The one receipt the measurement, mood and symptom quick entries share:
  // what was saved, in words, with an Undo.
  "src/components/forms/entry-saved-toast.tsx": { "toast.success": 1 },
  "src/components/documents/detail/use-document-detail-ai.ts": {
    "toast.success": 1,
  },
  "src/components/documents/detail/use-document-detail.ts": {
    "toast.success": 1,
  },
  "src/components/documents/vault/use-vault-library.ts": {
    "toast.success": 1,
  },
  "src/components/documents/vault/use-vault-bulk.ts": {
    "toast.success": 2,
  },
  // Recently deleted: the one restore's toast, which carries an "Open"
  // action the shared outcome toast has no slot for. It fires only on the
  // restore route's 200 for that one document, i.e. a document back in the
  // vault. Restore-all and delete-now go through toastWrittenOutcome.
  "src/components/documents/trash/use-recently-deleted.ts": {
    "toast.success": 1,
  },
  // The document picker's per-row result: tinted only for the `imported` /
  // `duplicate` outcome the import route returned for that one document, i.e.
  // a document the vault now holds. The run's headline goes through
  // WrittenOutcomeLine; a row sits inside a button, where its <p> cannot.
  "src/components/documents/sources/document-source-picker.tsx": {
    "text-success": 1,
  },
  "src/components/encounters/encounter-sheet.tsx": { "toast.success": 1 },
  // The delete toast carries the Undo, which the outcome module cannot hold.
  "src/components/encounters/treatment-series-sheet.tsx": {
    "toast.success": 1,
  },
  "src/components/error-details.tsx": { CheckCircle2: 2, "text-success": 1 },
  "src/components/illness/episode-menu.tsx": {
    CheckCircle2: 2,
    "toast.success": 1,
  },
  // A question that no field can take any more: the toast follows a clipboard
  // write that resolved; nothing is written to the record.
  "src/components/encounters/visit-questions-card.tsx": {
    "toast.success": 1,
  },
  // The Coach message action row: the copy tick after the clipboard write
  // resolved, and the remember icon and toast only for the self-context entry
  // the tap wrote (`adopted`); an entry that was already there gets a neutral
  // icon and `toast.info`.
  "src/components/insights/coach-panel/message-actions.tsx": {
    "text-success": 2,
    "toast.success": 1,
  },
  // The copy tick on a result table: shown only after the clipboard write
  // resolved, so it reports a copy that happened; nothing is written to the
  // record.
  // Not a write outcome: the mark beside today's value in the usual-range
  // read-out says the value sits inside its range, beside the up/down marks
  // for above and below. It reports a reading's place, never a write.
  "src/components/insights/derived/coach-read-strip.tsx": {
    "text-success": 1,
  },
  "src/components/insights/coach-panel/copy-table-button.tsx": {
    "text-success": 1,
  },
  "src/components/insights/coach-panel/reminder-suggestion-card.tsx": {
    "text-success": 1,
  },
  "src/components/insights/coach-panel/self-context-adopt-offer.tsx": {
    "text-success": 1,
  },
  "src/components/insights/coach-panel/suggested-action-card.tsx": {
    "text-success": 1,
  },
  // The delete-with-undo toast of every surface that deletes a conversation.
  "src/components/insights/coach-panel/use-coach.ts": { "toast.success": 1 },
  "src/components/insights/daily-briefing.tsx": { "text-success": 1 },
  "src/components/insights/insights-edit-mode.tsx": { "toast.success": 2 },
  "src/components/insights/insights-tab-strip.tsx": { "toast.success": 1 },
  "src/components/labs/biomarker-form.tsx": { "toast.success": 1 },
  "src/components/labs/biomarker-manager.tsx": { "toast.success": 2 },
  "src/components/labs/biomarker-header-actions.tsx": { "toast.success": 1 },
  "src/components/labs/lab-form.tsx": { "toast.success": 1 },
  "src/components/labs/lab-history-list.tsx": { "toast.success": 3 },
  "src/components/measurement-reminders/vorsorge-dashboard-card.tsx": {
    CheckCircle2: 2,
  },
  "src/components/measurement-reminders/checkups/checkup-card.tsx": {
    "text-success": 1,
  },
  "src/components/measurements/list/use-measurement-list-data.ts": {
    "toast.success": 3,
  },
  // The snooze's confirmation ("reminder again at 09:12").
  "src/components/medications/card-parts/use-dose-snooze.ts": {
    "toast.success": 1,
  },
  // The tone of the due and taken dose states, which every dose surface
  // renders through this one label (it reports no write).
  "src/components/medications/dose-state-label.tsx": { "text-success": 2 },
  "src/components/medications/dose-history/use-dose-history-ledger.ts": {
    "toast.success": 3,
  },
  // "Log past doses": the count the server recorded, only when above zero.
  "src/components/medications/backfill-doses-sheet.tsx": {
    "toast.success": 1,
  },
  "src/components/medications/intake-edit-dialog.tsx": { "toast.success": 1 },
  "src/components/medications/intake-history-list-v2.tsx": {
    "text-success": 1,
  },
  "src/components/medications/scheduling/schedule-history-timeline.tsx": {
    "toast.success": 2,
  },
  "src/components/medications/scheduling/schedule-times-editor.tsx": {
    "toast.success": 1,
  },
  "src/components/medications/sections/api-tokens-row.tsx": {
    "toast.success": 1,
  },
  "src/components/medications/sections/destructive-zone-section.tsx": {
    "toast.success": 4,
  },
  "src/components/medications/sections/inventory-dialogs.tsx": {
    "toast.success": 3,
  },
  "src/components/medications/sections/intake-tracking-section.tsx": {
    "toast.success": 1,
  },
  // v1.42.2 — the auto-mark-taken switch confirms the flip, like its
  // intake-tracking sibling.
  "src/components/medications/sections/auto-mark-taken-section.tsx": {
    "toast.success": 1,
  },
  "src/components/medications/sections/inventory-section.tsx": {
    "toast.success": 1,
  },
  // The save is awaited; a refused minimum shows the error toast instead.
  "src/components/medications/sections/minimum-stock-row.tsx": {
    "toast.success": 1,
  },
  // v1.40 — the delete names how many medications moved to Other.
  "src/components/medications/medication-categories-sheet.tsx": {
    "toast.success": 1,
  },
  "src/components/medications/sections/notifications-section.tsx": {
    "toast.success": 1,
  },
  "src/components/medications/sections/phase-config-sheet.tsx": {
    "toast.success": 1,
  },
  "src/components/medications/sections/settings-section.tsx": {
    "toast.success": 2,
  },
  // Same pair again: the batch summary names the record it landed in;
  // + the confirmation of the sweep's one Undo.
  "src/components/medications/take-all-due.ts": { "toast.success": 3 },
  // v1.36.x — one fewer: the log-intake path's three-armed toast collapsed
  // into the shared `intakeToastOptions` decision plus a single call pair.
  // + the row delete's toast and its undo's confirmation.
  "src/components/medications/use-medication-intake.ts": { "toast.success": 6 },
  "src/components/medications/wizard/medication-wizard-dialog.tsx": {
    "toast.success": 1,
  },
  "src/components/mood/manage/archived-tags-card.tsx": { "toast.success": 2 },
  "src/components/mood/manage/entry-sections-card.tsx": { "toast.success": 1 },
  "src/components/mood/manage/tag-editor-sheet.tsx": { "toast.success": 2 },
  "src/components/mood/manage/tag-groups-card.tsx": { "toast.success": 4 },
  "src/components/mood/manage/tag-manager-card.tsx": { "toast.success": 2 },
  "src/components/mood/mood-list.tsx": { "toast.success": 3 },
  // A source's state on the setup's sources screen, not a write's outcome.
  "src/components/onboarding/sources-screen.tsx": { "text-success": 1 },
  "src/components/practitioners/practitioner-list.tsx": { "toast.success": 1 },
  "src/components/records/allergy-form.tsx": { "toast.success": 1 },
  "src/components/records/allergy-manager.tsx": { "toast.success": 1 },
  "src/components/vaccinations/vaccination-sheet.tsx": { "toast.success": 1 },
  "src/components/records/conditions-manager.tsx": { "toast.success": 1 },
  "src/components/records/family-history-form.tsx": { "toast.success": 1 },
  "src/components/records/family-history-manager.tsx": { "toast.success": 1 },
  "src/components/settings/_info-tile.tsx": { "text-success": 1 },
  "src/components/records/about-me-note-manager.tsx": { "toast.success": 1 },
  "src/components/records/allergy-free-text-note.tsx": { "toast.success": 1 },
  "src/components/settings/account-section/avatar-section.tsx": {
    "text-success": 1,
  },
  "src/components/settings/account-section/index.tsx": { "text-success": 1 },
  "src/components/settings/advanced-section.tsx": { "text-success": 2 },
  "src/components/settings/ai/anthropic-provider-form.tsx": {
    "text-success": 1,
  },
  "src/components/settings/ai/codex-provider-form.tsx": { "text-success": 1 },
  "src/components/settings/ai/compat-provider-form.tsx": { "text-success": 1 },
  "src/components/settings/ai/fallback-chain-card.tsx": { "text-success": 1 },
  "src/components/settings/ai/local-provider-form.tsx": { "text-success": 1 },
  "src/components/settings/ai/openai-provider-form.tsx": { "text-success": 1 },
  "src/components/settings/ai/response-timeout-card.tsx": { "text-success": 1 },
  "src/components/settings/ai/runtime-actions-row.tsx": { "text-success": 2 },
  "src/components/settings/coach-memory-section.tsx": { "toast.success": 2 },
  "src/components/settings/coach-prefs-section.tsx": { "toast.success": 1 },
  "src/components/settings/dashboard-layout/use-dashboard-layout-draft.ts": {
    "toast.success": 2,
  },
  "src/components/settings/environment-homes-card.tsx": { "toast.success": 4 },
  "src/components/settings/environment-section.tsx": { "toast.success": 3 },
  "src/components/settings/insights-pill-order-section.tsx": {
    "toast.success": 1,
  },
  "src/components/settings/integrations/oauth-return.ts": {
    "toast.success": 2,
  },
  // The saved-credentials confirmation line.
  // Connected, a fetch queued, the home saved: confirmations of a request
  // that wrote no record (the fetch itself reports through `health`).
  "src/components/settings/integrations/dawarich-card.tsx": {
    "toast.success": 3,
  },
  "src/components/settings/integrations/credentials-form.tsx": {
    "text-success": 1,
  },
  // "Test connection" from the menu: the same ok line the button shows.
  "src/components/settings/integrations/integration-actions.tsx": {
    CheckCircle2: 2,
    "text-success": 1,
  },
  // "Copied" beside the diagnostics copy button.
  "src/components/settings/integrations/integration-card-parts.tsx": {
    "text-success": 1,
  },
  "src/components/settings/integrations/nightscout-card.tsx": {
    "text-success": 1,
  },
  // The connect form's "connected" line, the Nightscout form's twin.
  "src/components/settings/integrations/garmin-card.tsx": {
    "text-success": 1,
  },
  // A paused connection resumed.
  "src/components/settings/integrations/oauth-integration-card.tsx": {
    "text-success": 1,
  },
  "src/components/settings/mcp-section.tsx": {
    "text-success": 2,
    "toast.success": 1,
  },
  // The one that used to sit inside `account-section/index.tsx` — the card
  // moved to Settings → Security, the line moved with it.
  "src/components/settings/password-card.tsx": { "text-success": 1 },
  "src/components/settings/security-sessions-card.tsx": { "text-success": 1 },
  "src/components/settings/share-link-create-form.tsx": { "text-success": 3 },
  "src/components/settings/sources-section.tsx": { "toast.success": 2 },
  "src/components/settings/test-connection-button.tsx": {
    CheckCircle2: 2,
    "text-success": 1,
  },
  "src/components/settings/thresholds-editor-section.tsx": {
    "toast.success": 2,
  },
  "src/components/settings/trusted-devices-card.tsx": { "text-success": 1 },
  "src/components/targets/target-edit-sheet.tsx": { "toast.success": 2 },
  "src/components/ui/password-strength.tsx": { "text-success": 2 },
  // The success tone of the grade chip (a high confidence, a score that went
  // up). It states a grade beside a reading, never that a write succeeded;
  // the crosstab, confidence and score chips that each carried their own copy
  // of this class now render through it.
  "src/components/ui/score-pill.tsx": { "text-success": 1 },
  // The "Active" tone of the status chip: a connection's state, never that a
  // write succeeded. Every integration, channel and module badge that carried
  // its own copy of this class now renders through it.
  "src/components/ui/status-chip.tsx": { "text-success": 2 },
};

/**
 * Every surface that reports the result of a write, and the shared module it
 * must render that result through. `forbidsMarkers` is set where the surface
 * carries no legitimate success affordance of its own, so any marker in the
 * file is by definition a hand-rolled verdict.
 */
const RESULT_SURFACES: ReadonlyArray<{
  path: string;
  through: RegExp;
  forbidsMarkers: boolean;
}> = [
  // The import panel (#640) and the medication intake import (#650).
  {
    path: "src/components/settings/import-panel/csv-import-card.tsx",
    through: /CsvImportResultView|WrittenOutcomeLine/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/settings/import-panel/json-import-card.tsx",
    through: /CsvImportResultView|WrittenOutcomeLine/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/settings/import-panel/apple-health-import-card.tsx",
    through: /CsvImportResultView|WrittenOutcomeLine/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/settings/import-panel/import-result-view.tsx",
    through: /WrittenOutcomeLine/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/medications/intake-import-result.tsx",
    through: /WrittenOutcomeLine/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/medications/intake-import-dialog.tsx",
    through: /IntakeImportResultView/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/settings/import-panel/dose-history-import-card.tsx",
    through: /IntakeImportResultView/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/settings/import-panel/dose-history-verdict.tsx",
    through: /IntakeImportSkipGroups/,
    forbidsMarkers: true,
  },
  // The provider sync surfaces that were still gated on the transport. Every
  // integration card reports a sync through the shared action lines; Google
  // Health keeps its own because a run can outlive its request.
  {
    path: "src/components/settings/integrations/integration-actions.tsx",
    through: /WrittenOutcomeLine/,
    forbidsMarkers: false,
  },
  {
    path: "src/components/settings/integrations/google-health-card.tsx",
    through: /WrittenOutcomeLine/,
    forbidsMarkers: false,
  },
  {
    path: "src/components/labs/ocr-review-dialog.tsx",
    through: /toastWrittenOutcome/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/records/ai-profile-inclusion-manager.tsx",
    through: /toastWrittenOutcome/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/records/life-circumstances-manager.tsx",
    through: /toastWrittenOutcome/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/records/audit-c-panel.tsx",
    through: /toastWrittenOutcome/,
    forbidsMarkers: true,
  },
  {
    path: "src/components/records/free-text-take-over.tsx",
    through: /toastWrittenOutcome/,
    forbidsMarkers: true,
  },
];

function readCode(relativePath: string): string {
  return stripComments(readFileSync(join(REPO_ROOT, relativePath), "utf8"));
}

/** Every non-test component source file, as a repo-relative posix path. */
function componentSourceFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry === "__tests__") continue;
        walk(full);
        continue;
      }
      if (!entry.endsWith(".ts") && !entry.endsWith(".tsx")) continue;
      found.push(relative(REPO_ROOT, full).split(sep).join(posix.sep));
    }
  };
  walk(COMPONENT_ROOT);
  return found.sort();
}

function markerCounts(
  relativePath: string,
): Partial<Record<SuccessMarker, number>> {
  const source = readCode(relativePath);
  const counts: Partial<Record<SuccessMarker, number>> = {};
  for (const marker of SUCCESS_MARKERS) {
    const uses = source.split(marker).length - 1;
    if (uses > 0) counts[marker] = uses;
  }
  return counts;
}

describe("success affordance — owned by the outcome module, pinned everywhere else", () => {
  // A sweep that finds nothing agrees with every allowlist, so the size of
  // the tree being read is asserted before anything is concluded from it.
  // Pinned below the real component-file count with headroom, not at one.
  it("reads the tree it claims to sweep", () => {
    expect(componentSourceFiles().length).toBeGreaterThan(400);
  });

  it("lets no unlisted component reach for the success affordance", () => {
    const unlisted = componentSourceFiles()
      .filter((path) => !path.startsWith(PRESENTATION_DIR))
      .filter((path) => !(path in PINNED_AFFORDANCES))
      .filter((path) => Object.keys(markerCounts(path)).length > 0);
    expect(
      unlisted,
      unlisted.length > 0
        ? `File(s) hand-rolling a success affordance. Render the result through ` +
            `WrittenOutcomeLine / toastWrittenOutcome, or add a pinned entry ` +
            `here with a reason in the commit message: ${unlisted.join(", ")}`
        : undefined,
    ).toEqual([]);
  });

  it("holds every listed file to the exact count it was pinned at", () => {
    const drifted: string[] = [];
    for (const [path, pinned] of Object.entries(PINNED_AFFORDANCES)) {
      if (!existsSync(join(REPO_ROOT, path))) continue;
      const actual = markerCounts(path);
      for (const marker of SUCCESS_MARKERS) {
        const was = pinned[marker] ?? 0;
        const now = actual[marker] ?? 0;
        if (was !== now) {
          drifted.push(`${path}: ${marker} pinned at ${was}, found ${now}`);
        }
      }
    }
    expect(
      drifted,
      drifted.length > 0
        ? `A pinned file changed how often it reaches for the success ` +
            `affordance. An ADDED one is the defect this guard exists for; a ` +
            `REMOVED one is good news, update the count.\n${drifted.join("\n")}`
        : undefined,
    ).toEqual([]);
  });

  it("carries no stale entry — the guard-of-the-guard", () => {
    const stale = Object.keys(PINNED_AFFORDANCES).filter((path) => {
      if (!existsSync(join(REPO_ROOT, path))) return true;
      return Object.keys(markerCounts(path)).length === 0;
    });
    expect(
      stale,
      stale.length > 0
        ? `Pinned entr(ies) that no longer carry any marker (or no longer ` +
            `exist). Delete them. If EVERY entry is listed here, the scanner ` +
            `stopped matching and the guard is inert: ${stale.join(", ")}`
        : undefined,
    ).toEqual([]);
  });

  it("routes every write-reporting surface through the shared outcome module", () => {
    for (const surface of RESULT_SURFACES) {
      expect(
        readCode(surface.path),
        `${surface.path} must render its outcome through the shared module`,
      ).toMatch(surface.through);
    }
  });

  it("keeps the affordance out of the surfaces that own none of it", () => {
    const offenders = RESULT_SURFACES.filter(
      (surface) =>
        surface.forbidsMarkers &&
        Object.keys(markerCounts(surface.path)).length > 0,
    ).map((surface) => surface.path);
    expect(
      offenders,
      offenders.length > 0
        ? `Surface(s) hand-rolling the success affordance instead of ` +
            `classifying what was written: ${offenders.join(", ")}`
        : undefined,
    ).toEqual([]);
  });
});
