/**
 * A list a person puts in order is an `ArrangeList`, and its actions are
 * `ArrangeActions`.
 *
 * Five editors (the start page, the Insights overview, its detail pages, the
 * source ladders, the score) each had their own way to order, show or hide,
 * save and reset: a grip with arrows, a grip without, arrows without a grip;
 * a switch or an eye; Save waiting greyed out or appearing with the first
 * change, Cancel or none; Reset neutral or red. `ArrangeList`
 * (`ui/arrange-list.tsx`) is the start page's row in one place and
 * `ArrangeActions` (`settings/_arrange-actions.tsx`) its action row.
 *
 * What this pins:
 *   - `@dnd-kit` is imported by `arrange-list.tsx` alone, so a second
 *     sortable row cannot be written beside it. The mood tag cards still carry
 *     their own (each row also moves a tag to another group, edits and
 *     archives it); they are counted below, and the list only shrinks.
 *   - A file that renders an `ArrangeList` writes no Save or Cancel of its
 *     own, no `ActionPair` and no `ConfirmButton`: those come from
 *     `ArrangeActions`.
 *   - `ArrangeActions` never passes `destructive`: a reset puts back a
 *     default the person can change again, so it stays neutral.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const HOME = "components/ui/arrange-list.tsx";

/** Sortable lists not yet on `ArrangeList`. Only shrinks. */
const NOT_YET: readonly string[] = [
  "components/mood/manage/tag-groups-card.tsx",
  "components/mood/manage/tag-manager-card.tsx",
];

function sources(): { rel: string; code: string }[] {
  return walkSourceFiles(SRC, { floor: 1500, extensions: [".ts", ".tsx"] })
    .filter(
      (rel) =>
        !rel.includes("__tests__/") &&
        !rel.startsWith("generated/") &&
        !/\.test\.tsx?$/.test(rel),
    )
    .map((rel) => ({
      rel,
      code: stripComments(readSourceText(join(SRC, rel)), rel),
    }));
}

describe("one sortable list", () => {
  const files = sources();

  it("only ArrangeList imports @dnd-kit", () => {
    const importers = files
      .filter(({ code }) => /(?:from|import)\s+["']@dnd-kit\//.test(code))
      .map(({ rel }) => rel);
    expect(importers).toContain(HOME);
    expect(
      importers.filter((rel) => rel !== HOME).sort(),
      "Draw the rows with <ArrangeList> (ui/arrange-list.tsx) instead of a DndContext of your own.",
    ).toEqual([...NOT_YET].sort());
  });

  it("every editor on ArrangeList takes its actions from ArrangeActions", () => {
    const hosts = requireFloor(
      "files rendering <ArrangeList",
      files.filter(({ code }) => /<ArrangeList\b/.test(code)),
      6,
    );
    const own = hosts
      .filter(({ code }) =>
        /t\(\s*["']common\.(save|cancel)["']|<ActionPair\b|<ConfirmButton\b/.test(
          code,
        ),
      )
      .map(({ rel }) => rel);
    expect(
      own,
      "Save, Cancel and Reset of an ArrangeList editor come from <ArrangeActions>.",
    ).toEqual([]);
  });

  it("a reset in ArrangeActions stays neutral", () => {
    const actions = files.find(
      ({ rel }) => rel === "components/settings/_arrange-actions.tsx",
    );
    expect(actions, "settings/_arrange-actions.tsx is missing").toBeDefined();
    expect(actions!.code).toContain("<ConfirmButton");
    expect(
      actions!.code,
      "A reset puts back a default the person can change again: no `destructive`.",
    ).not.toMatch(/\bdestructive\b/);
  });
});
