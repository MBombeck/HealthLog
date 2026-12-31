import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import { CardQueryBody } from "../_card-query-body";

const query = {
  isPending: true,
  isError: false,
  error: null,
  refetch: () => undefined,
};

function loading(rows?: number): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <CardQueryBody flush query={query} slot="x" rows={rows}>
        <p>answer</p>
      </CardQueryBody>
    </I18nProvider>,
  );
}

describe("<CardQueryBody> while it loads", () => {
  it("holds the height of the rows to come", () => {
    // 4 rows of 56 px.
    expect(loading(4)).toContain("min-height:14rem");
  });

  it("stays one line where the height is not known", () => {
    expect(loading()).not.toContain("min-height:");
  });
});
