import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import en from "../../../../../messages/en.json";
import { ImportOutcome } from "../health-connect-import-card";

const { doneNothing } = en.settings.sections.export.import.healthConnect;

function render(counts: Parameters<typeof ImportOutcome>[0]) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <ImportOutcome {...counts} />
    </I18nProvider>,
  );
}

describe("<ImportOutcome>", () => {
  it("says how many values were not saved and to import the file again", () => {
    const html = render({ written: 12, refused: 0, unsaved: 3 });
    expect(html).toContain(
      "12 values imported. 3 values could not be saved. Import the file again.",
    );
    expect(html).toContain('data-outcome="partial"');
  });

  it("never calls it nothing new when the writes failed", () => {
    const html = render({ written: 0, refused: 0, unsaved: 1 });
    expect(html).toContain(
      "1 value could not be saved. Import the file again.",
    );
    expect(html).not.toContain(doneNothing);
    expect(html).toContain('data-outcome="failed"');
  });

  it("stays as it was when every write went through", () => {
    expect(render({ written: 12, refused: 0, unsaved: 0 })).toContain(
      ">12 values imported.<",
    );
    expect(render({ written: 0, refused: 0, unsaved: 0 })).toContain(
      doneNothing,
    );
  });
});
