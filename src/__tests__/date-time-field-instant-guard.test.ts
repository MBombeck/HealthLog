/**
 * One place turns an instant into a date-time field's text and back:
 * `src/lib/tz/instant-field.ts`. Ten edit forms each had their own cut to the
 * minute and re-parsed it on save, which moved every row they saved.
 *
 * Two rules over the source:
 *  - nothing else builds that text, neither by shifting an instant by the
 *    browser's offset nor from the local hours;
 *  - a file that seeds a field from a stored instant (`instantFieldValue`)
 *    reads it back through `instantFromField` with the stored instant. The
 *    field itself may sit in another file, as on the measurement edit.
 *
 * And one over the client: no component builds a time or a day from the
 * browser's zone (#2279). The profile's zone comes from
 * `useDisplayTimezone()`; the browser's is read only where it is itself the
 * subject, a zone offered as the profile's.
 *
 * What an edit sends is asserted per form in
 * `src/components/__tests__/edit-keeps-its-instant.browser.test.tsx`.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const HOME = "lib/tz/instant-field.ts";
/** Seeds a new entry from the current time; there is no stored instant. */
const NEW_ENTRY_SEED = "components/day/prefill.ts";
/** Reads the clock time off stored readings and seeds no field. */
const COMPARES_CLOCK_TIMES = "lib/measurements/glucose-context-default.ts";
const BUILDS_FIELD_TEXT =
  /\bgetTimezoneOffset\b|\b(?:pad\w*|String)\(\s*[\w.]+\.getHours\(\)/;

const READS_BROWSER_ZONE =
  /\bdetectBrowserTimezone\(|\bDateTimeFormat\(\)\s*\.resolvedOptions\(/;
/** A field's text, or a day at local midnight, parsed by the browser. */
const LOCAL_TEXT_AS_INSTANT =
  /new Date\(\s*[\w.]+\s*\)\.toISOString\(|T\d{2}:\d{2}(?::\d{2})?`/;
/** Today's date or month read off the device's calendar. */
const LOCAL_TODAY =
  /\bnow\.get(?:FullYear|Month|Date|Hours)\(|new Date\(\)\.get(?:FullYear|Month|Date|Hours)\(|\btodayKeyIn\(undefined/;
/** Where the browser's zone is offered as the profile's, or named beside it. */
const OFFERS_THE_DEVICE_ZONE = [
  "app/auth/register/page.tsx",
  "components/auth/owner-setup.tsx",
  "components/onboarding/units-screen.tsx",
  "components/settings/access/managed-profile-create-form.tsx",
  "components/settings/environment-section.tsx",
  "components/settings/report-selection/selection-panel.tsx",
  "components/settings/timezone-select.tsx",
  "components/ui/use-zone-note.ts",
  "hooks/device-zone-if-unset.ts",
];

/** `new Date(x).toISOString()` on a stored instant, never on a field's text. */
const REFORMATS_AN_INSTANT = [
  "components/illness/dates.ts",
  "components/medications/medication-card.tsx",
  "components/medications/medication-table.tsx",
];
/**
 * The date field's month reach (handed the profile's today), and the fallback
 * for a zone name the browser does not know.
 */
const CALENDAR_REACH = [
  "components/timeline/timeline-dates.ts",
  "components/ui/date-field.tsx",
];

/**
 * A date built from calendar parts is midnight on the device. These lay out a
 * month grid or compare calendar dates and never become a stored instant; a
 * day's bounds come from `localDayWindow` with the profile's zone.
 */
const DEVICE_MIDNIGHT = /new Date\(\s*[^()`"',]+(?:\(\))?\s*,|\.setHours\(/;
const LAYS_OUT_A_CALENDAR = [
  "components/cycle/calendar-window.ts",
  "components/cycle/cycle-calendar.tsx",
  "components/day/day-date-picker.tsx",
  "components/ui/date-field.tsx",
];

const files = walkSourceFiles(SRC, { floor: 3000 }).filter(
  (file) => !/__tests__|\.test\.|^generated\//.test(file),
);
const code = (file: string) => stripComments(readSourceText(join(SRC, file)));

describe("a stored instant in a date-time field", () => {
  it("becomes the field's text in one place", () => {
    expect(files.filter((f) => BUILDS_FIELD_TEXT.test(code(f)))).toEqual([]);
    expect(code(HOME)).toMatch(/\bzonedWallClockToUtc\(/);
    // The copy the entry forms used to carry.
    expect("pad(\n  d.getHours(),\n)").toMatch(BUILDS_FIELD_TEXT);
  });

  it("is read back against the stored instant by every form that opens one", () => {
    const seeded = files.filter(
      (f) =>
        f !== HOME &&
        f !== NEW_ENTRY_SEED &&
        f !== COMPARES_CLOCK_TIMES &&
        /\binstantFieldValue\(/.test(code(f)),
    );
    expect(seeded.length).toBeGreaterThanOrEqual(10);
    const offenders = seeded.filter(
      (f) =>
        !/\binstantFromField\(\s*[^,()]+,\s*[^,()]+,\s*[^)\s]/.test(code(f)) ||
        /new Date\(\s*[\w.]+\s*\)\.toISOString\(/.test(code(f)),
    );
    expect(offenders).toEqual([]);
  });

  it("never takes the browser's zone for a time or a day a person enters", () => {
    const client = files.filter(
      (f) => /^(components|hooks|app)\//.test(f) && !f.startsWith("app/api/"),
    );
    expect(client.length).toBeGreaterThan(1000);
    const hits = (pattern: RegExp) =>
      client.filter((f) => pattern.test(code(f)));

    expect(hits(READS_BROWSER_ZONE)).toEqual(OFFERS_THE_DEVICE_ZONE);
    expect(hits(LOCAL_TEXT_AS_INSTANT)).toEqual(REFORMATS_AN_INSTANT);
    expect(hits(LOCAL_TODAY)).toEqual(CALENDAR_REACH);

    expect(hits(DEVICE_MIDNIGHT)).toEqual(LAYS_OUT_A_CALENDAR);

    // The shapes the rule replaced, so a matcher that matches nothing fails.
    expect("Intl.DateTimeFormat().resolvedOptions().timeZone").toMatch(
      READS_BROWSER_ZONE,
    );
    for (const was of [
      "new Date(measuredAt).toISOString()",
      "new Date(form.takenAt).toISOString()",
      "new Date(`${expiry}T00:00:00`)",
    ]) {
      expect(was).toMatch(LOCAL_TEXT_AS_INSTANT);
    }
    for (const was of [
      "new Date(y, m - 1, d, 23, 59, 59, 999)",
      "to.setHours(23, 59, 59, 999)",
    ]) {
      expect(was).toMatch(DEVICE_MIDNIGHT);
    }
    expect("const now = new Date();\n  const y = now.getFullYear();").toMatch(
      LOCAL_TODAY,
    );
    expect("todayKeyIn(undefined)").toMatch(LOCAL_TODAY);
  });
});
