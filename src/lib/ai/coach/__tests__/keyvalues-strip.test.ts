/**
 * #1761 — the evidence block is cut out of model prose by the Coach's own
 * parser, wherever it turns up.
 */
import { describe, expect, it } from "vitest";

import {
  parseKeyValuesSentinel,
  stripKeyValuesBlocks,
  stripKeyValuesBlocksDeep,
} from "../keyvalues";

const BLOCK =
  "---KEYVALUES---\nKroki: 4200 [kroków/dzień] (ostatnie 7 dni)\nZapisy snu: 5 [zapisów] (ostatnie 7 dni)\n---END---";

describe("stripKeyValuesBlocks", () => {
  it("takes a trailing block out, as the Coach parser does", () => {
    const raw = `Krótki akapit z podsumowaniem dnia.\n\n${BLOCK}\n`;
    expect(stripKeyValuesBlocks(raw)).toBe(
      "Krótki akapit z podsumowaniem dnia.",
    );
    expect(stripKeyValuesBlocks(raw)).toBe(parseKeyValuesSentinel(raw).prose);
  });

  it("keeps the text after a closed block", () => {
    expect(stripKeyValuesBlocks(`First.\n${BLOCK}\nSecond.`)).toBe(
      "First.\n\nSecond.",
    );
  });

  it("drops an unterminated block to the end", () => {
    expect(
      stripKeyValuesBlocks("Prose.\n---KEYVALUES---\nKroki: 4200 [kroków]"),
    ).toBe("Prose.");
  });

  it("takes out every block", () => {
    expect(stripKeyValuesBlocks(`A.\n${BLOCK}\nB.\n${BLOCK}`)).toBe("A.\n\nB.");
  });

  it("returns text without a block unchanged", () => {
    const raw = "Nothing to cut ---END--- here.";
    expect(stripKeyValuesBlocks(raw)).toBe(raw);
  });
});

describe("stripKeyValuesBlocksDeep", () => {
  it("cleans every string at any depth and keeps untouched values by reference", () => {
    const clean = { headline: "Steady" };
    const payload = {
      summary: `Sum.\n${BLOCK}`,
      recommendations: [{ text: `Rec.\n${BLOCK}`, severity: "info" }],
      untouched: clean,
      count: 3,
      flag: null,
    };
    const out = stripKeyValuesBlocksDeep(payload);
    expect(out).toEqual({
      summary: "Sum.",
      recommendations: [{ text: "Rec.", severity: "info" }],
      untouched: clean,
      count: 3,
      flag: null,
    });
    expect(out.untouched).toBe(clean);
    expect(stripKeyValuesBlocksDeep(clean)).toBe(clean);
  });
});
