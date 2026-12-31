import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

/**
 * A person's text is never cut without a way to the rest.
 *
 * A multi-line `line-clamp-*` on a visit's reason and outcome, a mood note, a
 * side-effect note, a medication's note or a measurement's comment hid the
 * rest of the text from anyone who could not open an edit sheet, and once
 * from everyone. Every such clamp now runs through one building block,
 * `src/components/ui/clamped-text.tsx`, which measures the cut and offers
 * the chevron that opens the text in place.
 *
 * Any other multi-line clamp in `src/components` and `src/app` must be named
 * below with why it is not a person's free text. A one-line clamp
 * (`line-clamp-1`) is for labels (a name, a title, a body site) and is not
 * held here.
 */

const BLOCK = "src/components/ui/clamped-text.tsx";

const NOT_A_PERSONS_TEXT: Record<string, string> = {
  "src/components/command-palette/record-hit.tsx":
    "a search hit's snippet; the hit opens the record, which shows the text in full",
  "src/components/documents/document-card.tsx":
    "a document's title; the card opens the document",
  "src/components/dashboard/today-asks.tsx":
    "a row's name, whole in its tooltip; the row opens or answers it",
  "src/components/insights/tile-header.tsx":
    "a card title reserving two lines, app copy",
  "src/components/insights/trend-annotation.tsx":
    "a trend caption the app writes, bounded by its fixed slot",
  "src/components/layout/more-hub-groups.tsx": "a navigation label",
  "src/components/ui/arrange-list.tsx":
    "a row's name in an order editor: a tile, a source or a lab marker",
};

const CLAMP = /\bline-clamp-([2-9]|\d{2,})\b/;

describe("clamped person's text", () => {
  const root = process.cwd();
  const files = [
    ...walkSourceFiles(join(root, "src/components"), { floor: 500 }).map(
      (f) => `src/components/${f}`,
    ),
    ...walkSourceFiles(join(root, "src/app"), { floor: 300 }).map(
      (f) => `src/app/${f}`,
    ),
  ].filter((f) => !f.includes("/__tests__/") && !/\.test\.tsx?$/.test(f));
  const clamping = requireFloor(
    "files with a multi-line clamp",
    files.filter((f) =>
      CLAMP.test(stripComments(readSourceText(join(root, f)), f)),
    ),
    6,
  );

  it("finds the block it is meant to hold others to", () => {
    expect(clamping).toContain(BLOCK);
  });

  it("clamps a person's text only through the one block", () => {
    const stray = clamping.filter(
      (f) => f !== BLOCK && !(f in NOT_A_PERSONS_TEXT),
    );
    expect(stray).toEqual([]);
  });

  it("names no exception that no longer clamps", () => {
    const stale = Object.keys(NOT_A_PERSONS_TEXT).filter(
      (f) => !clamping.includes(f),
    );
    expect(stale).toEqual([]);
  });
});
