/**
 * The Daylio activity mapping stays light however many tags the account
 * holds: a closed row is one button, and an open row lists a few matches of
 * its search, never the whole catalogue as options.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { foldLabel } from "@/lib/i18n/fold-label";
import { queryKeys } from "@/lib/query-keys";
import {
  ActivityMapping,
  TAG_CHOICES_SHOWN,
  tagChoicesFor,
} from "../daylio-activity-mapping";

const TAGS = Array.from({ length: 600 }, (_, i) => ({
  key: `custom:t${i}`,
  labelKey: null,
  label: `Tag ${i}`,
  kind: "BINARY" as const,
}));

function render(activities: number): string {
  const client = new QueryClient();
  client.setQueryData(queryKeys.moodTagCatalog(), {
    categories: [{ tags: TAGS }],
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <ActivityMapping
          activities={Array.from({ length: activities }, (_, i) => ({
            name: `activity ${i}`,
            rows: 1,
            tag: i === 0 ? "custom:t7" : null,
          }))}
          mapped={{ "activity 1": "custom:t9" }}
          onMap={() => {}}
        />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("Daylio activity mapping", () => {
  it("renders one button per activity and no option list", () => {
    const html = render(500);
    expect(html).not.toContain("<option");
    expect(html.match(/data-slot="record-import-map-tag"/g)).toHaveLength(500);
    // The prefill: the matched tag, the person's choice, else a new tag.
    expect(html).toContain(">Tag 7<");
    expect(html).toContain(">Tag 9<");
    expect(html).toContain(">Create new<");
  });

  it("an open row offers a bounded list of matches", () => {
    const choices = TAGS.map((t) => ({
      key: t.key,
      label: t.label,
      folded: foldLabel(t.label),
    }));
    expect(tagChoicesFor(choices, "")).toHaveLength(TAG_CHOICES_SHOWN);
    expect(tagChoicesFor(choices, "tag 59").map((c) => c.label)).toEqual([
      "Tag 59",
      "Tag 590",
      "Tag 591",
      "Tag 592",
      "Tag 593",
      "Tag 594",
      "Tag 595",
      "Tag 596",
    ]);
    expect(tagChoicesFor(choices, "nothing")).toEqual([]);
  });
});
