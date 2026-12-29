import { describe, expect, it } from "vitest";

import en from "../../../../messages/en.json";
import { readSource, readSourceFolder } from "@/__tests__/helpers/source-files";

/**
 * The first tour stop tells a new user how to change their tiles. The copy
 * once promised a long-press that no tile implemented. These checks tie the
 * sentence to the code that has to back it.
 *
 * The sentence has to name at least one of the ways listed here. A copy
 * change that names none of them fails, so the check cannot go quiet by
 * matching nothing: either the copy names a way this file knows, or the new
 * way gets an entry here with the code that backs it.
 */
const body = en.onboarding.tour.steps.dashboardOverview.body;

function tileSources(): string {
  return readSourceFolder("src/components/dashboard/tiles", {
    floor: 3,
    extensions: [".tsx"],
  })
    .map(([, text]) => text)
    .join("\n");
}

const WAYS: ReadonlyArray<{
  name: string;
  named: RegExp;
  /** Throws or returns false when the code does not back the claim. */
  backed: () => boolean;
}> = [
  {
    name: "long-press",
    named: /long[\s-]?press/i,
    backed: () =>
      /long[\s-]?press|onContextMenu|useLongPress/i.test(tileSources()),
  },
  {
    name: "wrench",
    named: /wrench/i,
    backed: () => {
      // Throws if an anchor is gone: the header's customize control, and the
      // wrench that control draws on every page.
      readSource("src/components/dashboard/dashboard-header.tsx", [
        "<PageCustomizeButton",
        "/settings/layout/dashboard",
      ]);
      readSource("src/components/ui/page-customize.tsx", ["<Wrench"]);
      return true;
    },
  },
];

describe("dashboardOverview tour copy", () => {
  const named = WAYS.filter((way) => way.named.test(body));

  it("names at least one way to change the tiles", () => {
    expect(named.map((way) => way.name)).not.toEqual([]);
  });

  it.each(WAYS.map((way) => [way.name, way] as const))(
    "names %s only if the code backs it",
    (_name, way) => {
      if (way.named.test(body)) expect(way.backed()).toBe(true);
    },
  );
});
