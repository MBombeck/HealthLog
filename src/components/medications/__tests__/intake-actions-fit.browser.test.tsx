/**
 * Every medication card ends in the same row, two buttons side by side,
 * whatever state its dose is in and in every language. A label too long for
 * its half would stack the pair and make that one card taller than its
 * neighbours; such a label is reworded in its catalog.
 */
import { expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";

import { MedicationIntakeActions } from "@/components/medications/card-parts/medication-intake-actions";
import { DoseWords } from "@/components/medications/dose-words";
import { locales } from "@/lib/i18n/config";
import { renderWithApp } from "../../../../tests/browser/render";

/** What a card leaves its buttons on a 390 px phone. */
const ROW = 324;

const AT = new Date("2027-01-02T20:45:00.000Z");
const SNOOZE = {
  minutes: 30,
  snoozedUntil: null,
  canSnooze: true,
  busy: false,
  snooze: () => {},
};
type Props = Partial<Parameters<typeof MedicationIntakeActions>[0]>;
const STATES: Record<string, Props> = {
  plain: {},
  extra: { slot: { at: AT, binding: "extra" } },
  named: { slot: { at: AT, binding: "slot", named: true } },
  later: { snooze: SNOOZE },
};

/** The app's own font: a system font is narrower and would hide a long name. */
async function loadInter() {
  for (const [subset, unicodeRange] of [
    ["latin", "U+0000-00FF"],
    ["latin-ext", "U+0100-02BA"],
    ["cyrillic", "U+0400-04FF"],
  ]) {
    const { href } = new URL(
      `../../../app/fonts/inter/inter-${subset}.woff2`,
      import.meta.url,
    );
    const face = new FontFace("Inter", `url(${href})`, {
      weight: "100 900",
      unicodeRange,
    });
    document.fonts.add(face);
    onTestFinished(() => void document.fonts.delete(face));
    await face.load();
  }
}

it.each(locales)("%s: the two buttons share one line", async (locale) => {
  await page.viewport(390, 844);
  await loadInter();
  await renderWithApp(
    <div className="font-sans" style={{ width: ROW }}>
      {["TABLET", "TOPICAL"].map((form) => (
        <DoseWords key={form} deliveryForm={form}>
          {Object.entries(STATES).map(([state, props]) => (
            <div key={state} data-state-row={`${form} ${state}`}>
              <MedicationIntakeActions
                intakeLoading={null}
                onRecordIntake={() => {}}
                {...props}
              />
            </div>
          ))}
        </DoseWords>
      ))}
    </div>,
    { locale },
  );
  const rows = [...document.querySelectorAll<HTMLElement>("[data-state-row]")];
  expect(rows).toHaveLength(8);
  const stacked = rows
    .filter((row) => row.querySelector('[data-stacked="true"]'))
    .map((row) => `${row.dataset.stateRow}: ${row.textContent}`);
  expect(stacked).toEqual([]);
  expect(new Set(rows.map((row) => row.offsetHeight)).size).toBe(1);
});
