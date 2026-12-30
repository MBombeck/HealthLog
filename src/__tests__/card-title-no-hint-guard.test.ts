/**
 * A card title stands alone: no hint or description line under it.
 *
 * The text audit for 1.51 removed several hundred sentences that sat under a
 * title and explained it ("… appears here once …", "How your mood moves
 * with …", a band word under a value). They came back one card at a time,
 * because nothing refused them: every slot a description can take is an
 * ordinary `<p>`. This guard walks every component and page and counts the
 * three shapes a description under a title takes in this codebase:
 *
 * 1. `header`: a `<CardHeader>` that holds a title (`TileHeader` or
 *    `CardTitle`) and also a `<p>` or a `<CardDescription>`.
 * 2. `after-tile-header`: the first element after a `<TileHeader … />` is a
 *    `<p>` or a `<CardDescription>`.
 * 3. `section-title`: a bold line (`font-medium` / `font-semibold` on a
 *    `p`, `span` or `h2`–`h4`) directly followed by a muted `<p>`, the way a
 *    sub-section inside a card writes its own title and explainer.
 *
 * Shape 3 also matches a list row whose muted line is data (a date, a
 * dose, a source), which is why the allowlist below is a per-file count and
 * not a ban: every file that has such a pair today is listed with how many
 * it has and why they stay. A file not in the list must have none; a listed
 * file must have exactly its number, so a new explainer in a listed file
 * fails as well, and a count that drops must be written down.
 *
 * Kept on purpose, as decided with the audit:
 * - the illness course section ("How it unfolded"), whose framing lines and
 *   generated course text are the one place prose is wanted;
 * - the key findings on the Insights overview, which keep their full text.
 *
 * What it cannot see: a description rendered through a variable or a
 * component of its own between the title and the line, or a title built by
 * hand without the bold class. The explainer budget in
 * `e2e/text-budgets.json` counts what reaches the page; this guard stops the
 * common shapes before review.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder, stripComments } from "./helpers/source-files";

type Shape = "header" | "after-tile-header" | "section-title";

/** Index just past the end of the JSX opening tag starting at `start`. */
function endOfTag(source: string, start: number): number {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) return i + 1;
  }
  return source.length;
}

/** The helper slot of a row or a field: `SwitchRow description`, `FieldGroup hint`. */
function findRowHelpers(raw: string): string[] {
  const source = stripComments(raw, "x.tsx");
  return [...source.matchAll(/<(SwitchRow|FieldGroup)\b/g)]
    .map((m) => source.slice(m.index, endOfTag(source, m.index)))
    .flatMap((tag) => tag.match(/\s(?:description|hint)=[\s\S]*/) ?? []);
}

/** Skip whitespace, closing tags and `{/* … *\/}` comment expressions. */
const SKIP = /^(?:\s+|<\/[A-Za-z.]+\s*>|\{\s*\}|\{\/\*[\s\S]*?\*\/\})*/;

function findTitleHints(raw: string): Shape[] {
  const source = stripComments(raw, "x.tsx");
  const hits: Shape[] = [];

  for (const m of source.matchAll(
    /<CardHeader\b[^>]*>([\s\S]*?)<\/CardHeader>/g,
  )) {
    const body = m[1];
    if (
      /<(TileHeader|CardTitle)\b/.test(body) &&
      /<(p|CardDescription)\b/.test(body)
    )
      hits.push("header");
  }

  for (const m of source.matchAll(/<TileHeader\b/g)) {
    const after = source.slice(endOfTag(source, m.index));
    const rest = after.slice((after.match(SKIP)?.[0] ?? "").length);
    if (/^<(p|CardDescription)\b/.test(rest)) hits.push("after-tile-header");
  }

  for (const m of source.matchAll(
    /<(p|span|h[2-4])\b[^>]*className="[^"]*\bfont-(?:medium|semibold)\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/g,
  )) {
    if (m[2].length > 300) continue;
    const after = source.slice(m.index + m[0].length);
    const rest = after.slice((after.match(SKIP)?.[0] ?? "").length);
    if (/^<p\b[^>]*className="[^"]*\btext-muted-foreground/.test(rest))
      hits.push("section-title");
  }
  return hits;
}

const DATA =
  "a row's muted line is its value (date, dose, amount, source), not copy";
const STATE =
  "one line saying what happens next (empty, error, consent, safety); kept by the 1.51 text audit";
const KEPT =
  "a value caption or the one consequence of a setting; kept by the 1.51 text audit";

/**
 * File → [count, why the lines stay]. Counts are exact. The Insights key
 * findings (daily-briefing.tsx) keep their full text by the same decision as
 * the illness course; their lines are not a title-plus-description pair, so
 * they need no entry here.
 */
const ALLOWED: Record<string, [number, string]> = {
  "src/components/admin/backups/database-dump-row.tsx": [1, DATA],
  "src/components/admin/backups/restore-notices.tsx": [2, STATE],
  "src/components/auth/mfa-login-step.tsx": [1, STATE],
  "src/components/body-sites/body-sites-section.tsx": [1, DATA],
  "src/components/clinician/identity-sections.tsx": [
    1,
    "leaves the app on a share link, where the reader has no other context",
  ],
  "src/components/clinician/report-sections.tsx": [
    1,
    "leaves the app on a share link; the wellness disclaimer stays in context",
  ],
  "src/components/cycle/cycle-history-chart.tsx": [1, KEPT],
  "src/components/cycle/cycle-insight-summary-card.tsx": [1, DATA],
  "src/components/cycle/cycle-settings.tsx": [1, KEPT],
  "src/components/cycle/predictions-panel.tsx": [2, DATA],
  "src/components/dashboard/medication-intake-quick-add.tsx": [1, STATE],
  "src/components/documents/document-card.tsx": [2, DATA],
  "src/components/documents/document-facts-review.tsx": [2, DATA],
  "src/components/documents/trash/recently-deleted-view.tsx": [1, DATA],
  "src/components/documents/upload-zone.tsx": [1, DATA],
  "src/components/documents/vault/vault-drop-overlay.tsx": [1, STATE],
  "src/components/encounters/visit-card.tsx": [1, DATA],
  "src/components/gamification/recent-achievements-card.tsx": [1, DATA],
  "src/components/illness/illness-correlation-card.tsx": [
    3,
    `maintainer decision 12.12.2026: the illness course section ("How it unfolded") keeps its framing lines and generated course text`,
  ],
  "src/components/insights/coach-panel/coach-conversation.tsx": [1, STATE],
  "src/components/insights/coach-panel/guided-dialog-bubbles.tsx": [1, DATA],
  "src/components/insights/coach-panel/guided-questions-card.tsx": [1, STATE],
  "src/components/insights/coincident-deviation-card.tsx": [2, DATA],
  "src/components/insights/correlation-card.tsx": [2, DATA],
  "src/components/insights/derived/coverage-meter.tsx": [1, DATA],
  "src/components/insights/derived/tile-parts.tsx": [1, DATA],
  "src/components/insights/ketones/gki-card.tsx": [2, KEPT],
  "src/components/insights/labs-changes-card.tsx": [1, DATA],
  "src/components/insights/medication-efficacy-summary.tsx": [1, DATA],
  "src/components/insights/metric-target-summary.tsx": [1, DATA],
  "src/components/insights/mood/mood-prognosis-card.tsx": [1, DATA],
  "src/components/insights/mood/mood-stability-tile.tsx": [1, DATA],
  "src/components/insights/rest-mode-banner.tsx": [1, STATE],
  "src/components/insights/sleep/average-sleep-card.tsx": [1, DATA],
  "src/components/insights/sleep/sleep-night-card.tsx": [1, DATA],
  "src/components/insights/workout-detail/header.tsx": [1, DATA],
  "src/components/insights/workout-detail/hr-section.tsx": [1, KEPT],
  "src/components/measurement-reminders/checkups/postpone-sheet.tsx": [
    1,
    STATE,
  ],
  "src/components/medications/scheduling/schedule-history-timeline.tsx": [
    1,
    DATA,
  ],
  "src/components/medications/sections/data-portability-row.tsx": [2, KEPT],
  "src/components/medications/sections/destructive-zone-section.tsx": [2, DATA],
  "src/components/medications/sections/settings-section.tsx": [1, KEPT],
  "src/components/mental-health/check-in-wizard.tsx": [1, STATE],
  "src/components/mood/mood-list-rows.tsx": [1, DATA],
  "src/components/onboarding/server/recovery-step.tsx": [1, STATE],
  "src/components/onboarding/sources-screen.tsx": [2, DATA],
  "src/components/provenance/source-provenance-view.tsx": [1, DATA],
  "src/components/records/family-history-manager.tsx": [1, DATA],
  "src/components/settings/access/managed-profile-activity.tsx": [1, STATE],
  "src/components/settings/access/managed-profile-card.tsx": [2, STATE],
  "src/components/settings/access/managed-profile-guardians.tsx": [1, DATA],
  "src/components/settings/ai/named-chains-parts.tsx": [1, DATA],
  "src/components/settings/security-activity-card.tsx": [1, DATA],
  "src/components/settings/security-section/recovery-codes-panel.tsx": [
    1,
    STATE,
  ],
  "src/components/settings/security-section/security-keys-card.tsx": [1, DATA],
  "src/components/settings/security-sessions-card.tsx": [2, DATA],
  "src/components/symptoms/symptoms-section.tsx": [1, DATA],
};

describe("card title has no hint line", () => {
  it("matches each shape and ignores a title alone", () => {
    expect(
      findTitleHints(
        `<CardHeader><TileHeader title={a} /></CardHeader><CardContent><p className="text-muted-foreground">{v}</p></CardContent>`,
      ),
    ).toEqual([]);
    expect(
      findTitleHints(
        `<CardHeader><TileHeader title={a} /><p className="text-muted-foreground">{t("x.subtitle")}</p></CardHeader>`,
      ),
    ).toEqual(["header", "after-tile-header"]);
    expect(
      findTitleHints(
        `<div><TileHeader icon={I} title={t("a")} right={<b>{x}</b>} />\n  {/* note */}\n  <CardDescription>{t("b")}</CardDescription></div>`,
      ),
    ).toEqual(["after-tile-header"]);
    expect(
      findTitleHints(
        `<p className="text-sm font-medium">{t("s.title")}</p>\n<p className="text-muted-foreground mt-1 text-xs">{t("s.body")}</p>`,
      ),
    ).toEqual(["section-title"]);
  });

  it("no card or section title grows a description line", () => {
    const files = (
      [
        ["src/components", 900],
        ["src/app", 120],
      ] as const
    ).flatMap(([dir, floor]) =>
      readSourceFolder(dir, {
        floor,
        extensions: [".tsx"],
        include: (rel) => !rel.includes("__tests__/"),
      }).map(([rel, source]) => ({ path: `${dir}/${rel}`, source })),
    );

    let titles = 0;
    const found: Record<string, number> = {};
    for (const { path, source } of files) {
      titles += (source.match(/<(TileHeader|CardTitle)\b/g) ?? []).length;
      const n = findTitleHints(source).length;
      if (n > 0) found[path] = n;
    }
    // A walk that saw no titles would pass for the wrong reason.
    expect(titles).toBeGreaterThan(100);

    const offenders: string[] = [];
    for (const [path, n] of Object.entries(found)) {
      const allowed = ALLOWED[path]?.[0] ?? 0;
      if (n !== allowed)
        offenders.push(`${path}: ${n} description line(s), allowed ${allowed}`);
    }
    for (const [path, [n]] of Object.entries(ALLOWED)) {
      if (!(path in found))
        offenders.push(`${path}: allowed ${n}, found none; drop the entry`);
    }
    expect(offenders).toEqual([]);
  });

  /**
   * Rows and fields that carry a helper sentence. A label speaks for itself
   * (ui-standards §17); lower this when a helper goes, never raise it.
   */
  const ROW_HELPERS = 42;

  it("a row or a field explains itself with its label", () => {
    expect(
      findRowHelpers(
        `<SwitchRow label={t("a")} onCheckedChange={(on) => set(on)} description={t("b")} />\n<FieldGroup label={t("c")}>{t("d")}</FieldGroup>`,
      ),
    ).toHaveLength(1);
    const helpers = ["src/components", "src/app"].flatMap((dir) =>
      readSourceFolder(dir, {
        floor: 100,
        extensions: [".tsx"],
        include: (rel) => !rel.includes("__tests__/"),
      }).flatMap(([, source]) => findRowHelpers(source)),
    );
    expect(helpers).toHaveLength(ROW_HELPERS);
  });
});
