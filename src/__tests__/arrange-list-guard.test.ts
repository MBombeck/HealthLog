/**
 * A list a person puts in order is an `ArrangeList`, and its actions are
 * `ArrangeActions`.
 *
 * The layout editors (the start page with its score rings, the Insights
 * overview and its navigation chips, the source ladders, the
 * medication order and categories, the module orders of illnesses, checkups
 * and labs) each had their own way to order, show or hide, save and reset:
 * a grip with arrows, a grip without, arrows without a grip; a switch, a
 * check or an eye; Save waiting greyed out, appearing with the first change,
 * or no Save at all because every move wrote at once; Cancel or none.
 * `ArrangeList` (`ui/arrange-list.tsx`) is the start page's row in one place
 * and `ArrangeActions` (`settings/_arrange-actions.tsx`) its action row.
 *
 * What this pins:
 *   - `@dnd-kit` is imported by `arrange-list.tsx` alone, and no other file
 *     names a "move up" control, so a second sortable row (a drag list or a
 *     list of arrows) cannot be written beside it. The mood tag cards (each
 *     row also moves a tag to another group, edits and archives it) and the
 *     AI provider chains still carry their own; they are counted below, and
 *     the lists only shrink.
 *   - Every editor on `ArrangeList` renders `ArrangeActions`, in its own
 *     file or in the one card file named for it below; `ModuleOrderEditor`
 *     renders it itself, so none of its hosts can write at every move.
 *   - None of those files writes a Save, Cancel or Done of its own, an
 *     `ActionPair`, a `ConfirmButton` or an arrow icon.
 *   - A reset in `ArrangeActions` that writes at once after a question
 *     answers it with the destructive action (the arrangement is gone), and
 *     its trigger stays an outline button.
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
const ACTIONS = "components/settings/_arrange-actions.tsx";

/** Drag lists not yet on `ArrangeList`. Only shrinks. */
const NOT_YET_DRAG: readonly string[] = [
  "components/mood/manage/tag-groups-card.tsx",
  "components/mood/manage/tag-manager-card.tsx",
];

/** Arrow lists not yet on `ArrangeList`. Only shrinks. */
const NOT_YET_ARROWS: readonly string[] = [
  "components/mood/manage/tag-groups-card.tsx",
  "components/mood/manage/tag-manager-card.tsx",
  "components/settings/ai/fallback-chain-card.tsx",
  "components/settings/ai/named-chains-parts.tsx",
];

/**
 * Not a list somebody arranges: each question of a visit is stored on its own
 * the moment it changes, also from a second device, and its row menu moves it
 * by one place beside edit and delete. A Save for the order would hold back
 * the ticks.
 */
const ROW_MENU_MOVES: readonly string[] = [
  "components/encounters/visit-questions-card.tsx",
];

/**
 * A list drawn in a part of a card whose action row the card file renders:
 * part -> the card file and the part's component in it.
 */
const ACTIONS_IN: Readonly<
  Record<string, { card: string; component: string }>
> = {
  "components/settings/dashboard-layout/widget-lists.tsx": {
    card: "components/settings/dashboard-layout-section.tsx",
    component: "WebWidgetList",
  },
  "components/settings/dashboard-layout/hero-ring-picker.tsx": {
    card: "components/settings/dashboard-layout-section.tsx",
    component: "HeroRingPicker",
  },
};

const OWN_ACTIONS =
  /t\(\s*["'][\w.]*\.(?:save|cancel|done)["']|<ActionPair\b|<ConfirmButton\b/;

/** An arrow icon of its own: a second way to draw "move up" or "move down". */
const OWN_ARROWS =
  /import\s*\{[^}]*\b(?:ArrowUp|ArrowDown|ChevronUp|MoveUp|MoveDown)\b[^}]*\}\s*from\s*["']lucide-react["']/;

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
  const byRel = new Map(files.map((f) => [f.rel, f.code]));

  it("only ArrangeList imports @dnd-kit", () => {
    const importers = files
      .filter(({ code }) => /(?:from|import)\s+["']@dnd-kit\//.test(code))
      .map(({ rel }) => rel);
    expect(importers).toContain(HOME);
    expect(
      importers.filter((rel) => rel !== HOME).sort(),
      "Draw the rows with <ArrangeList> (ui/arrange-list.tsx) instead of a DndContext of your own.",
    ).toEqual([...NOT_YET_DRAG].sort());
  });

  it("only ArrangeList draws arrows that move a row", () => {
    const movers = files
      .filter(({ code }) => /\.moveUp["'`]/.test(code))
      .map(({ rel }) => rel);
    expect(movers).toContain(HOME);
    expect(
      movers.filter((rel) => rel !== HOME).sort(),
      "Move rows with <ArrangeList>'s arrows instead of up and down buttons of your own.",
    ).toEqual([...NOT_YET_ARROWS, ...ROW_MENU_MOVES].sort());
  });

  it("every editor on ArrangeList saves through ArrangeActions", () => {
    const hosts = requireFloor(
      "files rendering <ArrangeList",
      files.filter(
        ({ rel, code }) => rel !== HOME && /<ArrangeList\b/.test(code),
      ),
      7,
    );
    const missing = hosts
      .map(({ rel, code }) => {
        const part = ACTIONS_IN[rel];
        const actions = part ? byRel.get(part.card) : code;
        return /<ArrangeActions\b/.test(actions ?? "") ? null : rel;
      })
      .filter((rel): rel is string => rel !== null);
    expect(
      missing,
      "An editor on <ArrangeList> renders <ArrangeActions> (Reset, Cancel, Save), in its own file or its card's (ACTIONS_IN).",
    ).toEqual([]);
    for (const { card, component } of Object.values(ACTIONS_IN)) {
      expect(byRel.get(card) ?? "", `${card} renders <${component}>`).toMatch(
        new RegExp(`<${component}\\b`),
      );
    }
  });

  it("ModuleOrderEditor carries ArrangeActions itself", () => {
    const editor = byRel.get("components/module-list/module-order-editor.tsx");
    expect(editor).toContain("<ArrangeList");
    expect(
      editor,
      "Every host of ModuleOrderEditor saves through Save, never at each move.",
    ).toMatch(/<ArrangeActions\b/);
    expect(editor).not.toMatch(/\bonChange\b/);
  });

  it("no editor writes a Save, Cancel or Reset of its own", () => {
    const editors = new Set<string>();
    for (const { rel, code } of files) {
      if (rel === ACTIONS || rel === HOME) continue;
      if (/<(?:ArrangeList|ArrangeActions|ModuleOrderEditor)\b/.test(code)) {
        editors.add(rel);
      }
    }
    requireFloor("arrangement editors", [...editors], 12);
    const own = [...editors].filter((rel) =>
      OWN_ACTIONS.test(byRel.get(rel) ?? ""),
    );
    expect(
      own,
      "Save, Cancel and Reset of an arrangement come from <ArrangeActions>.",
    ).toEqual([]);
    const arrows = [...editors].filter((rel) =>
      OWN_ARROWS.test(byRel.get(rel) ?? ""),
    );
    expect(
      arrows,
      "An arrangement editor moves rows with <ArrangeList>'s arrows, not arrow icons of its own.",
    ).toEqual([]);
  });

  it("a confirmed reset in ArrangeActions answers with the destructive action", () => {
    const actions = byRel.get(ACTIONS);
    expect(actions, `${ACTIONS} is missing`).toBeDefined();
    const confirm = actions!.slice(actions!.indexOf("<ConfirmButton"));
    const props = confirm.slice(0, confirm.indexOf("/>"));
    expect(props, "the reset's question").toMatch(/\bdestructive\b/);
    expect(props, "the reset's trigger stays outline").toContain(
      'variant="outline"',
    );
  });
});
