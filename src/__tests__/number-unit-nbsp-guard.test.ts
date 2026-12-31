import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { NBSP, withUnit } from "@/lib/format/unit-join";

import { readSourceFolder, readSourceText } from "./helpers/source-files";

/**
 * A number and its unit never break apart in server-worded text.
 *
 * The clients render the lead, the digest, the briefing and every
 * `serverText.*` sentence as delivered, so a plain space between "91" and
 * "%" lets a narrow line end on the figure and start the next with the
 * sign. The join is U+00A0 (`withUnit` and `NBSP`), in the message
 * bundles and in the server code that joins a value and a unit itself.
 *
 * Bundle rule: a placeholder, an ICU `#` or a digit, then a plain space,
 * then a unit (a `{...unit...}` placeholder, "%", or a unit symbol from
 * `UNITS`) fails, in every bundle. Words are not units: "{count} Tage" keeps
 * its ordinary space, and so does a letter that is a word in a language
 * ("w" in Polish, "e" in Italian); the abbreviations that are units only in
 * one language sit in `PER_BUNDLE`.
 *
 * zh-CN: no space at all before a Chinese measure word ("3天"), which is the
 * zh-CN typography guard's rule, while a Latin unit keeps its space, now a
 * no-break one ("82 kg"). This guard checks that the no-break space
 * never stands before a Han character after a count, so it cannot undo the
 * measure-word rule.
 *
 * Code: server text that joins a value and a unit itself goes through
 * `withUnit()` or `NBSP`; the formatter tests pin the joined output. A
 * template that sets a plain space between a value and a unit placeholder
 * (or `%`, `mmHg`, `kg`, `mg`, `bpm`, `kcal`) fails under `src/lib` and
 * `src/app`, except in the files counted in `PLAIN_JOINS`: the doctor
 * report, the FHIR text, the dose labels the web still splits, and log
 * lines. Model prompts under `src/lib/ai` are never shown and are not held.
 */

const MESSAGES_DIR = join(__dirname, "../../messages");

const UNITS = [
  "%",
  "‰",
  "°C",
  "°F",
  "kg/m²",
  "kg",
  "mg/dL",
  "mg/dl",
  "mmol/L",
  "mmol/l",
  "mmol/mol",
  "mg",
  "µg",
  "μg",
  "mcg",
  "ng/mL",
  "ng",
  "g",
  "lbs",
  "lb",
  "oz",
  "kcal",
  "kJ",
  "mL",
  "ml",
  "dL",
  "dl",
  "km",
  "mi",
  "cm",
  "mm",
  "m/s",
  "mmHg",
  "bpm",
  "Hz",
  "dB",
  "ms",
  "sec",
  "s",
  "min",
  "Min",
  "h",
  "Std",
  "d",
  "yr",
  "MB",
  "GB",
  "KB",
  "kB",
  "TB",
  "IE",
  "IU",
  "ккал",
  "кг/м²",
  "кг",
  "мг",
  "мл",
  "км",
  "см",
  "мм",
  "м/с",
  "уд/мин",
  "мин",
  "ч",
  "сек",
  "дн",
  "МБ",
  "ГБ",
  "КБ",
];

/** Abbreviations that are a unit in one language and a word in another. */
const PER_BUNDLE: Record<string, string[]> = {
  "nl.json": ["u"],
  "fr.json": ["j"],
  "it.json": ["g"],
  "de.json": ["T", "J"],
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function unitAlternation(extra: readonly string[] = []): string {
  return [...UNITS, ...extra]
    .sort((a, b) => b.length - a.length)
    .map(escape)
    .join("|");
}

const UNIT_PLACEHOLDER = String.raw`\{[^{}\s,]*[uU]nit[^{}\s,]*\}`;
const COUNT = String.raw`\{[^{}\s,]+\}|#|\d`;

function breakingJoin(extra: readonly string[] = []): RegExp {
  return new RegExp(
    `(?:${COUNT})[ \\u2009](?:${UNIT_PLACEHOLDER}|(?:${unitAlternation(extra)})(?![\\p{L}\\p{N}'’]))`,
    "u",
  );
}

interface Entry {
  key: string;
  value: string;
}

function flatten(node: unknown, prefix: string, out: Entry[]): Entry[] {
  if (typeof node === "string") out.push({ key: prefix, value: node });
  else if (node && typeof node === "object" && !Array.isArray(node)) {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  }
  return out;
}

const BUNDLES = readdirSync(MESSAGES_DIR).filter((f) => f.endsWith(".json"));

function entries(file: string): Entry[] {
  return flatten(JSON.parse(readSourceText(join(MESSAGES_DIR, file))), "", []);
}

describe("number and unit: the rule, on its own", () => {
  const rule = breakingJoin();

  it("flags a breaking space between a count and a unit", () => {
    for (const s of [
      "liegt bei {value} %",
      "{value} {unit}",
      "{low}–{high} {glucoseUnit}",
      "{count, plural, other {# kg}}",
      "über 140 mmHg",
      "{hours} h {minutes} min",
      "{size} MB.",
    ]) {
      expect(rule.test(s), s).toBe(true);
    }
  });

  it("accepts the no-break join and leaves words alone", () => {
    for (const s of [
      "liegt bei {value} %",
      "{value} {unit}",
      "{count} Tage",
      "{name} s'est connecté",
      "{value} w ciągu",
      "{value}%",
      "3天",
    ]) {
      expect(rule.test(s), s).toBe(false);
    }
  });

  it("joins through withUnit with U+00A0", () => {
    expect(NBSP).toBe(" ");
    expect(withUnit("91", "%")).toBe("91 %");
    expect(withUnit(5, "")).toBe("5");
    expect(withUnit(5, null)).toBe("5");
  });
});

describe("number and unit: the bundles", () => {
  it("walks every locale", () => {
    expect(BUNDLES.length).toBeGreaterThanOrEqual(11);
  });

  it.each(BUNDLES)(
    "%s joins no count and unit with a breaking space",
    (file) => {
      const rule = breakingJoin(PER_BUNDLE[file] ?? []);
      const all = entries(file);
      expect(all.length).toBeGreaterThan(1000);
      const offenders = all
        .filter((e) => rule.test(e.value))
        .map((e) => `${e.key}: ${e.value}`);
      expect(offenders).toEqual([]);
    },
  );

  it("zh-CN never sets a no-break space before a Han character after a count", () => {
    const rule = new RegExp(`(?:${COUNT})\\u00a0[\\u4e00-\\u9fff]`, "u");
    const offenders = entries("zh-CN.json")
      .filter((e) => rule.test(e.value))
      .map((e) => `${e.key}: ${e.value}`);
    expect(offenders).toEqual([]);
  });

  it("zh-CN keeps a Latin unit's space, as a no-break one", () => {
    const joined = new RegExp(`(?:${COUNT})\\u00a0(?:kg|mmHg|%)`, "u");
    expect(entries("zh-CN.json").some((e) => joined.test(e.value))).toBe(true);
  });
});

describe("number and unit: server code", () => {
  const RAW_JOIN =
    /\$\{[^}]+\} (?:\$\{[^}]*[uU]nit[^}]*\}|(?:%|mmHg|kg|mg|bpm|kcal)(?![\p{L}\p{N}]))/gu;

  /**
   * Files that still join a value and its unit with a plain space, and how
   * often, exactly. Lower a count when a join moves to `withUnit`, drop the
   * file at zero; never raise one or add a file.
   */
  const PLAIN_JOINS: Record<string, number> = {
    "src/lib/doctor-report-pdf/activity-effect-sections.ts": 4,
    "src/lib/doctor-report-pdf/clinical-records-notes-section.ts": 1,
    "src/lib/doctor-report-pdf/measurements-charts-section.ts": 10,
    "src/lib/doctor-report-pdf/medication-mood-wellness-section.ts": 1,
    "src/lib/fhir/series.ts": 1,
    "src/lib/fhir/resources/glucose.ts": 1,
    "src/lib/insights/glp1-plateau.ts": 2,
    "src/lib/jobs/measurement-maintenance.ts": 1,
    "src/lib/jobs/reaction-line.ts": 4,
    "src/lib/labs/fhir-import/map-observation.ts": 1,
    // The stored text of an untouched dose ("2 tablets"), written, not shown.
    "src/lib/medications/slot-dose-text.ts": 1,
    // The one text of a dose step, in the form `Medication.dose` is stored in;
    // the day view and the timeline each joined their own before.
    "src/lib/medications/dose-on-day.ts": 1,
    "src/lib/medications/ingredients/composition.ts": 1,
    "src/lib/medications/leaflet-registries.ts": 1,
    "src/lib/seizures/report.ts": 1,
    "src/app/api/medications/[id]/glp1/dose-changes/route.ts": 1,
    "src/app/api/medications/[id]/glp1/dose-changes/[doseChangeId]/route.ts": 1,
  };

  const count = (text: string) => [...text.matchAll(RAW_JOIN)].length;

  it("the source matcher sees a plain join and passes a no-break one", () => {
    expect(count("`${d.doseValue} ${d.doseUnit}`")).toBe(1);
    expect(count("`${num(x)} %`")).toBe(1);
    expect(count("`${sys}/${dia} mmHg`")).toBe(1);
    expect(count("`${d.doseValue}\u00a0${d.doseUnit}`")).toBe(0);
    expect(count("withUnit(d.doseValue, d.doseUnit)")).toBe(0);
    expect(count("`${count} kgs of words`")).toBe(0);
    expect(count("`${n} mgmt`")).toBe(0);
  });

  it("no server file joins a value and a unit with a plain space unless counted", () => {
    const files = [
      ["src/lib", 800],
      ["src/app", 400],
    ].flatMap(([dir, floor]) =>
      readSourceFolder(dir as string, {
        floor: floor as number,
        include: (rel) =>
          !rel.includes("__tests__/") &&
          !/\.test\.tsx?$/.test(rel) &&
          !(dir === "src/lib" && rel.startsWith("ai/")),
      }).map(([rel, text]) => [`${dir}/${rel}`, count(text)] as const),
    );
    const found = Object.fromEntries(files.filter(([, n]) => n > 0));
    const over = Object.entries(found)
      .filter(([file, n]) => n !== (PLAIN_JOINS[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} (listed ${PLAIN_JOINS[file] ?? 0})`);
    expect(over).toEqual([]);
    // A file that no longer joins by hand leaves the list, so the list stays
    // the truth and a count can only fall.
    const stale = Object.keys(PLAIN_JOINS).filter((file) => !(file in found));
    expect(stale).toEqual([]);
  });
});
