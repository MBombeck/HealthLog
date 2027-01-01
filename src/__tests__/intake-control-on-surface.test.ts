import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import { readSourceFolder } from "./helpers/source-files";

/**
 * A take that is already recorded says where to record a real second one, by
 * the name of a control. That control has to be on the page the person is on:
 * the detail page calls it "Log past dose", the list and the dashboard "Log
 * intake".
 */
const TITLE = "medications.intakeForm.title";
const PAST_DOSE = "medications.detail.verlauf.backfill";

/** Each surface that records a take, and the files its page draws the control in. */
const SURFACES: Record<string, { named: string; drawnIn: string[] }> = {
  "components/medications/medication-card.tsx": {
    named: TITLE,
    drawnIn: ["app/medications/page-client.tsx"],
  },
  "components/medications/glp1-medication-card.tsx": {
    named: TITLE,
    drawnIn: ["app/medications/page-client.tsx"],
  },
  "components/medications/medication-table.tsx": {
    named: TITLE,
    drawnIn: ["app/medications/page-client.tsx"],
  },
  "components/medications/take-all-due-dialog.tsx": {
    named: TITLE,
    drawnIn: ["app/medications/page-client.tsx"],
  },
  // The list's own; a card or the detail page hands it their name.
  "components/medications/log-intake-dialog.tsx": {
    named: TITLE,
    drawnIn: ["app/medications/page-client.tsx"],
  },
  "components/dashboard/medication-intake-quick-add.tsx": {
    named: TITLE,
    drawnIn: [
      "components/dashboard/dashboard-header.tsx",
      "components/layout/capture-picker.tsx",
    ],
  },
  "components/medications/detail/overview/today-card.tsx": {
    named: PAST_DOSE,
    drawnIn: ["components/medications/detail/overview/intake-card.tsx"],
  },
  "components/medications/dose-history/use-dose-history-ledger.ts": {
    named: PAST_DOSE,
    drawnIn: ["components/medications/dose-history-ledger.tsx"],
  },
  "components/medications/dose-history-add-dialog.tsx": {
    named: PAST_DOSE,
    drawnIn: ["components/medications/dose-history-ledger.tsx"],
  },
};

/** The shared parts every surface goes through: they name nothing themselves. */
const SHARED = [
  "components/medications/already-recorded-toast.ts",
  "components/medications/take-all-due.ts",
  "components/medications/use-card-intake.tsx",
  "components/medications/use-medication-intake.ts",
];

const RECORDS =
  /\b(useCardIntake|useMedicationIntake|runLogIntake|runRecordIntake|runTakeAllDue|showAlreadyRecorded)\(/;

const files = new Map(
  readSourceFolder("src", {
    floor: 1000,
    include: (rel) => !/(^|\/)(__tests__|generated)\//.test(rel),
  }),
);

describe("where the notice of a recorded dose sends a person", () => {
  it("knows every surface that records a take", () => {
    const found = [...files]
      .filter(([path, text]) => RECORDS.test(text) && !SHARED.includes(path))
      .map(([path]) => path)
      .sort();
    expect(
      found,
      "list the surface with the control of its page that opens the intake form, and pass its name as `control`",
    ).toEqual(Object.keys(SURFACES).sort());
  });

  it.each(Object.entries(SURFACES))(
    "%s names a control of its own page",
    (path, { named, drawnIn }) => {
      // Its own labels aside: the detail page also draws the control.
      const code = files.get(path)!.replace(/\bt\(\s*"[\w.]+"/g, "t(");
      expect(code.includes(`"${PAST_DOSE}"`)).toBe(named === PAST_DOSE);
      for (const host of drawnIn) {
        const keys = [
          ...(files.get(host) ?? "").matchAll(/\bt\(\s*"([\w.]+)"/g),
        ].map((match) => match[1]);
        for (const locale of locales) {
          const { t } = getServerTranslator(locale);
          expect(
            keys.map((key) => t(key)),
            `${host} in ${locale}`,
          ).toContain(t(named));
        }
      }
    },
  );
});
