import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { locales } from "@/lib/i18n/config";
import { resolveIntlLocale } from "@/lib/format-locale";

import { readSourceFolder, readSourceText } from "./helpers/source-files";

/**
 * Three ways the same text used to be written differently from one surface
 * to the next, each held at its source.
 *
 * 1. A percent is written the locale's way. A message bundle sets between a
 *    number and "%" exactly the space `Intl.NumberFormat` sets for its locale
 *    (a no-break space in German, none in English), and a component prints a
 *    share through `fmt.percent`, never as `${n}%` by hand. "100%" on the
 *    medication card stood beside "100 %" on its detail page.
 * 2. A row label has no colon. "Nächste Einnahme:", "Quelle: WHO" read as a
 *    form from another app beside every label that has none (ui-standards
 *    §20). A key named as a label or a prefix carries no colon at its end or
 *    before its value.
 * 3. "Optional" is one mark, `OptionalMark`, not a word inside a label
 *    string. The label strings that still carry it are counted; the count
 *    only falls.
 */

const ROOT = join(__dirname, "../..");
const MESSAGES_DIR = join(ROOT, "messages");

type Entry = { key: string; value: string };

function entries(file: string): Entry[] {
  const out: Entry[] = [];
  const walk = (node: unknown, prefix: string) => {
    if (typeof node === "string") {
      out.push({ key: prefix, value: node });
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        walk(v, prefix ? `${prefix}.${k}` : k);
      }
    }
  };
  walk(JSON.parse(readSourceText(join(MESSAGES_DIR, file))), "");
  return out;
}

const BUNDLES = readdirSync(MESSAGES_DIR).filter((f) => f.endsWith(".json"));

describe("a percent is written the locale's way", () => {
  it("reads every locale the app ships", () => {
    expect(BUNDLES.length).toBe(locales.length);
  });

  for (const locale of locales) {
    it(`${locale}.json sets the locale's own space before "%"`, () => {
      const formatted = new Intl.NumberFormat(resolveIntlLocale(locale), {
        style: "percent",
      }).format(0.8);
      // Turkish writes the sign in front: "%80".
      const inFront = formatted.startsWith("%");
      const sep = inFront
        ? formatted.slice(1, formatted.indexOf("8"))
        : formatted.slice(formatted.indexOf("0") + 1, -1);
      const joins = (value: string) => [
        ...value.matchAll(
          inFront ? /%([ \u00a0\u202f]?)[\d{#]/g : /[\d}#]([ \u00a0\u202f]?)%/g,
        ),
      ];
      const found = entries(`${locale}.json`).filter(
        (e) => joins(e.value).length > 0,
      );
      // The rule cannot pass on a bundle that holds no percent at all.
      expect(found.length).toBeGreaterThan(0);
      const offenders = found
        .filter((e) => joins(e.value).some((m) => m[1] !== sep))
        .map((e) => e.key);
      expect(offenders).toEqual([]);
    });
  }

  /**
   * `${n}%` in a component. A `%` in a CSS length (a bar's width, a gradient
   * stop) is geometry, not text, and is told apart by the property it sits
   * in; the two files below build only such lengths.
   */
  const GEOMETRY_ONLY = new Set([
    "src/components/insights/derived/usual-day-track.tsx",
    "src/components/targets/range-bar.tsx",
  ]);
  const HAND_BUILT = /\$\{[^`]*\}%(?=[`,)])|\}%<|\}%\s*$/;
  const CSS_CONTEXT =
    /\b(width|height|left|right|top|bottom|translate\w*|inset|offset|flexBasis|maxWidth|minWidth|transform|startOffset)\b|calc\(|%\)/;

  it("no component builds a percent by hand", () => {
    const files = ["src/components", "src/app"].flatMap((dir) =>
      readSourceFolder(dir, {
        floor: 100,
        include: (rel) => !rel.includes("__tests__/"),
      }).map(([rel, text]) => [`${dir}/${rel}`, text] as const),
    );
    const offenders: string[] = [];
    for (const [rel, text] of files) {
      if (GEOMETRY_ONLY.has(rel)) continue;
      text.split("\n").forEach((line, i) => {
        if (HAND_BUILT.test(line) && !CSS_CONTEXT.test(line)) {
          offenders.push(`${rel}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("the source matcher sees a hand-built percent", () => {
    expect(HAND_BUILT.test("{rate}%</span>")).toBe(true);
    expect(HAND_BUILT.test("label: `${n}%`,")).toBe(true);
    expect(HAND_BUILT.test("{fmt.percent(rate / 100)}")).toBe(false);
  });
});

describe("a row label has no colon", () => {
  /** Keys that name a row's label though their name does not say so. */
  const ROW_LABEL_KEYS = new Set([
    "medications.nextIntake",
    "measurementReminders.nextDueLabel",
    "measurementReminders.lastDoneLabel",
    "targets.sourceLabel",
    "vaccinations.info.sourceLabel",
    "insights.workouts.detail.sportAverageLabel",
    "records.life.auditC.legacyLabel",
    "medications.lastIntake",
    "targets.average30d",
    "documents.upload.storageUsed",
    "records.life.auditC.source",
  ]);
  /**
   * Strings that end in a colon on purpose: a sentence that leads into the
   * list, code or steps printed under it, never a row label. A new string
   * ending in a colon fails until it is added here or loses its colon.
   */
  const LEAD_INS = new Set([
    "doctorReport.labsSourceRangeNote",
    "medications.importDescription",
    "medications.efficacy.segmented.confoundersTitle",
    "medications.composition.unmatchedTitle",
    "charts.colorGreen",
    "charts.colorOrange",
    "charts.colorRed",
    "settings.ai.deviceCodeStep1",
    "settings.ai.deviceCodeStep2",
    "settings.googleHealthResourceFailuresTitle",
    "settings.integrationRedirectGuide.step2",
    "admin.aiServerKey.legacyGrantOrigins",
    "coach.crisis.offer",
    "coachNudges.reminderSurfacedLeadOne",
    "coachNudges.reminderSurfacedLeadMany",
    "labs.merge.aliasesAdded",
    "recordImport.markersMatched",
    "recordImport.markersCreated",
    "recordImport.daylio.tagsMatched",
    "recordImport.daylio.tagsCreated",
    "recordImport.daylio.metricsMatched",
    "recordImport.daylio.metricsCreated",
    "seizures.report.markersTitle",
    "seizures.report.classificationNote",
  ]);
  // A key named `…Label` is as often a button's aria label ("Open: {title}")
  // as a row label, so only the named row labels and the visible prefixes
  // are held to "no colon before the value".
  const isRowLabel = (key: string) =>
    ROW_LABEL_KEYS.has(key) || /[pP]refix$/.test(key);
  const COLON = /[:：][\s\u00a0]*(\{|$)/;
  const TRAILING_COLON = /[:：][\s\u00a0]*$/;
  const en = new Map(entries("en.json").map((e) => [e.key, e.value]));

  it("every named row label and lead-in exists", () => {
    // A renamed or deleted key would otherwise leave the rule holding nothing.
    const missing = [...ROW_LABEL_KEYS, ...LEAD_INS].filter((k) => !en.has(k));
    expect(missing).toEqual([]);
  });

  it("the colon matchers see a colon before a value or at the end", () => {
    expect(COLON.test("Next intake:")).toBe(true);
    expect(COLON.test("Source: {source}")).toBe(true);
    expect(COLON.test("Quelle:\u00a0{source}")).toBe(true);
    expect(COLON.test("来源：{source}")).toBe(true);
    expect(COLON.test("Next intake")).toBe(false);
    expect(COLON.test("Ratio 1:2")).toBe(false);
    expect(TRAILING_COLON.test("Markers: ")).toBe(true);
    expect(TRAILING_COLON.test("Source: {source}")).toBe(false);
  });

  for (const file of BUNDLES) {
    it(`${file} has no label ending in a colon`, () => {
      const all = entries(file);
      const labels = all.filter((e) => isRowLabel(e.key));
      // Every named key is held, plus the prefixes.
      expect(labels.filter((e) => ROW_LABEL_KEYS.has(e.key)).length).toBe(
        ROW_LABEL_KEYS.size,
      );
      expect(labels.length).toBeGreaterThan(ROW_LABEL_KEYS.size);
      const offenders = labels
        .filter((e) => COLON.test(e.value))
        .map((e) => `${e.key}: ${e.value}`);
      expect(offenders).toEqual([]);
      // Any other string ending in a colon is a row label nobody named.
      const unnamed = all
        .filter((e) => TRAILING_COLON.test(e.value) && !LEAD_INS.has(e.key))
        .map((e) => `${e.key}: ${e.value}`);
      expect(unnamed).toEqual([]);
    });
  }
});

describe("optional is one mark", () => {
  /**
   * Label strings that still write the word themselves, in German. Lower
   * this when one moves to `OptionalMark`; never raise it.
   */
  const REMAINING = 3;

  it("the German bundle carries no more than the known remainder", () => {
    const inLabel = entries("de.json").filter((e) =>
      /\((o|O)ptional\)/.test(e.value),
    );
    expect(inLabel.length).toBeLessThanOrEqual(REMAINING);
  });

  it("every locale has the mark", () => {
    for (const file of BUNDLES) {
      const mark = entries(file).find((e) => e.key === "common.optionalMark");
      expect(mark?.value, file).toBeTruthy();
    }
  });
});
