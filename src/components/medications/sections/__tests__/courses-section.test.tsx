import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";

import { CoursesRow } from "../courses-section";

function render(onChangeDose?: () => void) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <QueryClientProvider client={new QueryClient()}>
        <CoursesRow
          medicationId="med-1"
          courses={[]}
          canStartCourse={false}
          canEdit
          showTitle={false}
          onChangeDose={onChangeDose}
        />
      </QueryClientProvider>
    </I18nProvider>,
  );
}

/**
 * The dose is edited under the supply's packaging, but people look for it
 * with the courses; the courses carry one row that leads there.
 */
describe("CoursesRow change-dose row", () => {
  it("offers the row when the caller can open the dose edit", () => {
    const html = render(() => {});
    expect(html).toContain('data-slot="medication-course-change-dose"');
    expect(html).toContain("Change dose");
  });

  it("leaves it out without that right", () => {
    expect(render()).not.toContain("medication-course-change-dose");
  });
});
