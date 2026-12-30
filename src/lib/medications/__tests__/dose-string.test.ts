import { describe, expect, it } from "vitest";

import { parseDoseMg } from "../dose-string";

describe("parseDoseMg", () => {
  it("parses standard 'X mg' strings", () => {
    expect(parseDoseMg("7.5 mg")).toBe(7.5);
    expect(parseDoseMg("15 mg")).toBe(15);
    expect(parseDoseMg("0.25 mg")).toBe(0.25);
  });

  it("accepts comma as decimal separator for German locale input", () => {
    expect(parseDoseMg("12,5 mg")).toBe(12.5);
    expect(parseDoseMg("0,25")).toBe(0.25);
  });

  it("returns NaN on unparseable input", () => {
    expect(Number.isNaN(parseDoseMg(""))).toBe(true);
    expect(Number.isNaN(parseDoseMg("as needed"))).toBe(true);
    expect(Number.isNaN(parseDoseMg("mg"))).toBe(true);
  });

  it("extracts the first number when units precede / follow", () => {
    expect(parseDoseMg("dose: 2.5 mg")).toBe(2.5);
    expect(parseDoseMg("2.5mg")).toBe(2.5);
  });

  it("strips leading whitespace when the regex picks the number", () => {
    expect(parseDoseMg("   5 mg")).toBe(5);
  });
});
