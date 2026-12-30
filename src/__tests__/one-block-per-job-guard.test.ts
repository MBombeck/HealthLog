/**
 * One building block per job (UI standards section 6), for four jobs the app
 * had solved several times over:
 *
 * - a notice inside a card, sheet or form is `Notice`. Fifteen hand-made
 *   boxes stood beside it, in four radii and three text sizes;
 * - a choice chip is `OptionChip`. Eleven toggles had five looks for
 *   "chosen", and four of them no focus ring;
 * - the add action in a page header is `PageAddButton`;
 * - a confirmation is `ConfirmButton` or `ConfirmDialog`. A hand-built
 *   `AlertDialog` is for a dialog that asks for more than a yes.
 *
 * A failed form is a plain `role="alert"` line, never a red box.
 *
 * Read as text, tests excluded. Not matched (stated, not hidden): a class
 * assembled at runtime, and a button or box that reaches the page through a
 * wrapper with its own name or a variable. Every exception carries its reason,
 * and one that no longer applies fails; the two ratchets only fail upwards.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

const files = (
  [
    ["components", 700],
    ["app", 100],
  ] as const
).flatMap(([folder, floor]) =>
  readSourceFolder(`src/${folder}`, { floor, extensions: [".tsx"] })
    .filter(([rel]) => !rel.includes("__tests__"))
    .map(([rel, source]) => ({ path: `${folder}/${rel}`, source })),
);

/** Per-file count of a finding, compared with the allowed count both ways. */
function expectExactly(
  found: Record<string, number>,
  allowed: Record<string, number>,
) {
  expect(found).toEqual(allowed);
}

/** The files that hold more of a finding than their ratchet allows. */
function above(
  found: Record<string, number>,
  ratchet: Record<string, number>,
): string[] {
  return Object.keys(found).filter(
    (path) => found[path] > (ratchet[path] ?? 0),
  );
}

function count(find: (source: string) => number): Record<string, number> {
  return Object.fromEntries(
    files
      .map(({ path, source }) => [path, find(source)] as const)
      .filter(([, n]) => n > 0)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

const OPENING = (tag: string) =>
  new RegExp(
    `<${tag}\\b((?:[^>{"]|"[^"]*"|=>|\\{(?:[^{}]|\\{(?:[^{}]|\\{[^{}]*\\})*\\})*\\})*?)>`,
    "g",
  );

/** A status wash with a box's padding, or the thick left edge. */
function noticeBoxes(source: string): number {
  return [...source.matchAll(/"([^"\n]*)"/g)].filter(
    ([, c]) =>
      /\bborder-l-4\b/.test(c) ||
      (/(?:^|\s)bg-(?:info|warning|success|destructive|primary)\/(?:5|10|15|20)(?=\s|$)/.test(
        c,
      ) &&
        /(?:^|\s)(?:p-[234]|px-[34])(?=\s|$)/.test(c) &&
        !/rounded-full/.test(c)),
  ).length;
}

function choicePills(source: string): number {
  return [...source.matchAll(OPENING("button"))].filter(
    ([, attrs]) =>
      /aria-pressed|role="(?:radio|checkbox)"/.test(attrs) &&
      /rounded-full/.test(attrs),
  ).length;
}

/** A `<Button …><Plus` anywhere in the `actions` of a `<PageHeader>`. */
function headerAdds(source: string): number {
  let hits = 0;
  for (const m of source.matchAll(/<PageHeader\b/g)) {
    const at = source.indexOf("actions={", m.index);
    if (at < 0) continue;
    let depth = 0;
    let i = at + "actions=".length;
    for (; i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}" && --depth === 0) break;
    }
    if (/<Plus\b/.test(source.slice(at, i))) hits++;
  }
  return hits;
}

const alertDialogs = (source: string) =>
  [...source.matchAll(/<AlertDialog(?=[\s>])/g)].length;

describe("one building block per job", () => {
  it("a notice is Notice", () => {
    expectExactly(count(noticeBoxes), {
      // The steps of the device sign-in, with a code to type.
      "components/admin/central-codex-section.tsx": 1,
      // The doctor's own document, set apart from the app on purpose.
      "components/clinician/identity-sections.tsx": 1,
      "components/clinician/report-sections.tsx": 1,
      // A panel of model text, and what the Coach is reading: content.
      "components/documents/document-ai-panels.tsx": 1,
      "components/insights/coach-panel/self-context-adopt-offer.tsx": 1,
      "components/insights/coach-panel/sources-rail.tsx": 1,
      // The strips across the shell, one look among themselves.
      "components/layout/demo-banner.tsx": 1,
      "components/layout/mfa-enrollment-banner.tsx": 1,
      "components/layout/offline-banner.tsx": 1,
      "components/layout/shared-record-banner.tsx": 1,
      // What to do in a long seizure: a safety panel with its own anatomy.
      "components/seizures/quick-log-card.tsx": 1,
      "components/seizures/seizure-summary.tsx": 1,
      // A secret shown once, with its copy button.
      "components/settings/mcp-section.tsx": 1,
      "components/settings/share-link-create-form.tsx": 1,
      "components/ui/notice.tsx": 1,
      // The centred line above the sign-in form while the app waits for it.
      "app/auth/login/page.tsx": 1,
    });
  });

  it("a choice chip is OptionChip", () => {
    expectExactly(count(choicePills), {
      // A severity from 1 to 5: round number keys, not chips.
      "components/cycle/log-day-sheet.tsx": 1,
      // Chart controls that carry their series' colour.
      "components/insights/coach-panel/result-chart.tsx": 1,
      "components/insights/sleep/sleep-night-overlays.tsx": 1,
      "components/ui/option-chip.tsx": 1,
    });
  });

  it("the add action of a page header is PageAddButton", () => {
    expect(
      files.filter(({ source }) => source.includes("<PageAddButton")).length,
    ).toBeGreaterThan(10);
    expect(above(count(headerAdds), HEADER_ADD_RATCHET)).toEqual([]);
  });

  it("a confirmation is ConfirmButton or ConfirmDialog", () => {
    const found = count(alertDialogs);
    // The primitive itself is in the scan, so an empty match set fails.
    expect(found["components/ui/confirm-button.tsx"]).toBe(2);
    expect(above(found, ALERT_DIALOG_RATCHET)).toEqual([]);
  });
});

/** Hand-made header adds still to move. Only ever shorter. */
const HEADER_ADD_RATCHET: Record<string, number> = {
  "app/medications/page-client.tsx": 2,
  "components/care/care-page-header.tsx": 1,
};

/**
 * Hand-built dialogs. Some ask for more than a yes (a typed name, a choice, a
 * re-sign-in); the plain ones among them move to `ConfirmDialog` with the next
 * change to their file. Only ever shorter.
 */
const ALERT_DIALOG_RATCHET: Record<string, number> = {
  "components/admin/backups/backup-target-dialog.tsx": 1,
  "components/admin/backups/restore-dialog.tsx": 1,
  "components/admin/encryption-section.tsx": 1,
  "components/admin/measurement-maintenance-card.tsx": 1,
  "components/admin/pulse-day-mean-card.tsx": 1,
  "components/admin/push-relay-enable-dialog.tsx": 1,
  "components/admin/user-management-section.tsx": 1,
  "components/admin/web-push-vapid-section.tsx": 1,
  "components/data-list/delete-button.tsx": 1,
  "components/data-list/selection-action-bar.tsx": 1,
  "components/emergency-card/wallet-relay-gate.tsx": 1,
  "components/encounters/encounter-sheet.tsx": 1,
  "components/encounters/treatment-series-sheet.tsx": 1,
  "components/forms/use-seeded-form-dismissal.tsx": 1,
  "components/measurement-reminders/checkups/checkup-card.tsx": 1,
  "components/measurement-reminders/checkups/postpone-sheet.tsx": 1,
  "components/measurements/list/delete-matching-dialog.tsx": 1,
  "components/measurements/list/measurement-edit-sheet.tsx": 1,
  "components/medications/dose-history/ledger-confirms.tsx": 1,
  "components/medications/medication-categories-sheet.tsx": 1,
  "components/medications/sections/courses-section.tsx": 1,
  "components/mood/manage/archived-tags-card.tsx": 1,
  "components/mood/manage/tag-groups-card.tsx": 1,
  "components/mood/mood-list.tsx": 1,
  "components/practitioners/practitioner-list.tsx": 1,
  "components/settings/security-section/existing-factor-reauth-dialog.tsx": 1,
  "components/settings/security-section/passkey-list-section.tsx": 1,
  "components/settings/security-section/totp-card.tsx": 2,
  "components/ui/confirm-button.tsx": 2,
  "components/vaccinations/booster-mint-prompt.tsx": 1,
  "components/vaccinations/custom-vaccine-sheet.tsx": 1,
  "components/vaccinations/vaccination-sheet.tsx": 1,
};
