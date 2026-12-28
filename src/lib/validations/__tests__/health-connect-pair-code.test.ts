/**
 * The pairing code as a person types it. The web shows it in groups of four,
 * so the exchange reads spaces and capitals as the code they stand for and
 * nothing looser.
 */
import { describe, expect, it } from "vitest";

import { hcPairRequestSchema } from "../health-connect-pairing";

const CODE = "hcp_0123456789abcdef0123456789abcdef";
const GROUPED = "hcp_ 0123 4567 89ab cdef 0123 4567 89ab cdef";

function read(code: string): string | null {
  const parsed = hcPairRequestSchema.safeParse({
    code,
    installId: "abcdefghijklmnop",
  });
  return parsed.success ? parsed.data.code : null;
}

describe("hcPairRequestSchema code", () => {
  it.each([
    ["as minted", CODE],
    ["in the groups the web shows", GROUPED],
    ["with a capital first letter", `H${CODE.slice(1)}`],
    ["in capitals, with stray space around it", ` ${GROUPED.toUpperCase()} `],
  ])("reads the code %s", (_label, typed) => {
    expect(read(typed)).toBe(CODE);
  });

  it.each([
    ["a digit short", CODE.slice(0, -1)],
    ["a digit long", `${CODE}0`],
    ["without its prefix", CODE.slice(4)],
    ["with a letter outside hex", `${CODE.slice(0, -1)}g`],
    ["with dashes", GROUPED.replaceAll(" ", "-")],
  ])("refuses a code %s", (_label, typed) => {
    expect(read(typed)).toBeNull();
  });
});
