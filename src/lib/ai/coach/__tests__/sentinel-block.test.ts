/**
 * One cutter for every block in a Coach reply: no block swallows another, in
 * either order, and no fragment of a marker reaches the prose.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "@/__tests__/helpers/source-files";

import {
  COACH_BLOCK_END,
  COACH_BLOCK_NAMES,
  blockField,
  coachBlockMarker,
  cutCoachBlock,
  stripCoachBlocks,
  type CoachBlockName,
} from "../sentinel-block";

const block = (name: CoachBlockName, body = `id: ${name}`) =>
  `${coachBlockMarker(name)}\n${body}\n${COACH_BLOCK_END}`;
const PAIRS = COACH_BLOCK_NAMES.flatMap((a) =>
  COACH_BLOCK_NAMES.filter((b) => b !== a).map((b) => [a, b] as const),
);

describe("cutCoachBlock", () => {
  it.each(PAIRS)("%s before %s: both bodies survive", (a, b) => {
    const raw = `Prose.\n${block(a)}\n${block(b)}\nMore.`;
    const first = cutCoachBlock(raw, a);
    expect(first).toMatchObject({ body: `\nid: ${a}\n`, closed: true });
    const second = cutCoachBlock(first.prose, b);
    expect(second).toMatchObject({ body: `\nid: ${b}\n`, closed: true });
    expect(second.prose).toBe("Prose.\n\nMore.");
  });

  it.each(PAIRS)("an unclosed %s ends where %s starts", (a, b) => {
    const raw = `Prose.\n${coachBlockMarker(a)}\nid: ${a}\n${block(b)}`;
    const first = cutCoachBlock(raw, a);
    expect(first.closed).toBe(false);
    expect(blockField(first.body ?? "", "id")).toBe(a);
    const second = cutCoachBlock(first.prose, b);
    expect(blockField(second.body ?? "", "id")).toBe(b);
    expect(second.prose).toBe("Prose.");
  });

  it.each(COACH_BLOCK_NAMES)("cuts every %s and reads the first", (name) => {
    const raw = `A.\n${block(name, "id: 1")}\nB.\n${block(name, "id: 2")}\nC.`;
    const cut = cutCoachBlock(raw, name);
    expect(cut.prose).toBe("A.\n\nB.\n\nC.");
    expect(blockField(cut.body ?? "", "id")).toBe("1");
  });

  it("caps the body and says so", () => {
    const cut = cutCoachBlock(
      block("REMEMBER", "x".repeat(50)),
      "REMEMBER",
      10,
    );
    expect(cut.body).toHaveLength(10);
    expect(cut.truncated).toBe(true);
  });

  it("returns text without a block unchanged, a bare separator included", () => {
    const raw = "One.\n\n---\n\nTwo.\n---\n";
    expect(cutCoachBlock(raw, "KEYVALUES")).toEqual({
      prose: raw,
      body: null,
      closed: false,
      truncated: false,
    });
  });
});

describe("a reply cut off inside a marker", () => {
  it.each(COACH_BLOCK_NAMES)("leaves no fragment of %s", (name) => {
    const marker = coachBlockMarker(name);
    for (let len = 4; len <= marker.length; len++) {
      const raw = `Worth a look.\n${marker.slice(0, len)}`;
      expect(stripCoachBlocks(raw), marker.slice(0, len)).toBe("Worth a look.");
      expect(cutCoachBlock(raw, name).prose).toBe("Worth a look.");
    }
  });

  it("leaves no fragment of the end marker", () => {
    for (let len = 4; len <= COACH_BLOCK_END.length; len++) {
      const raw = `Fine.\n${coachBlockMarker("REMEMBER")}\nnote: x\n${COACH_BLOCK_END.slice(0, len)}`;
      expect(stripCoachBlocks(raw)).toBe("Fine.");
    }
  });
});

describe("stripCoachBlocks", () => {
  it("takes every block and an end marker without one", () => {
    const all = COACH_BLOCK_NAMES.map((name) => block(name)).join("\n");
    expect(stripCoachBlocks(`Prose.\n${all}\n${COACH_BLOCK_END}\nEnd.`)).toBe(
      "Prose.\n\nEnd.",
    );
  });
});

describe("no second cutter", () => {
  // A marker as a string or a template, or a pattern that opens with one.
  const SPELLED =
    /(["'`])---[A-Z][A-Z-]*---\1|`---\$\{|\/(?:\^|\\[ns][*+?]?)*---[A-Z[(]/g;

  it("recognises every way a cutter spelled its marker", () => {
    for (const source of [
      'const OPEN = "---REMEMBER---";',
      "const open = `---${name}---`;",
      "answer.replace(/---[A-Z-]+---[\\s\\S]*?---END---/g, '')",
      "raw.split(/\\n---END---/)",
      "raw.match(/^\\s*---(\\w+)---/)",
    ]) {
      expect(source.match(SPELLED), source).not.toBeNull();
    }
  });

  it("spells a marker in sentinel-block.ts only", () => {
    const spelled = scanSourceMatches(join(process.cwd(), "src/lib"), SPELLED, {
      fileFloor: 1000,
      // The end marker and the template of the opening ones.
      matchFloor: 2,
      include: (rel) => !rel.includes("__tests__/"),
      stripComments: true,
    });
    expect([...new Set(spelled.map((m) => m.file))]).toEqual([
      "ai/coach/sentinel-block.ts",
    ]);
  });
});
