import { describe, expect, it } from "vitest";

import {
  firstPhoneNumber,
  phoneNumbersIn,
  phoneSegments,
} from "../phone-numbers";

const dials = (line: string) => phoneNumbersIn(line).map((n) => n.dial);

describe("phoneNumbersIn", () => {
  it.each([
    ["Sam +49 (170) 123-4567", ["+491701234567"]],
    ["Sam +49 (0)170 1234567", ["+491701234567"]],
    ["River 030 / 1234 5678", ["03012345678"]],
    ["River (030) 1234567", ["0301234567"]],
    ["Sam (brother), 0170.123.4567", ["01701234567"]],
    ["Sam 030 1234567 / 0170 7654321", ["0301234567", "01707654321"]],
    ["Sam 0301234567, mobile +49 170 7654321", ["0301234567", "+491707654321"]],
    ["Sam (555) 010-9999", ["5550109999"]],
    ["Sam 555-010-9999", ["5550109999"]],
    ["Sam +1 (555) 010-9999", ["+15550109999"]],
    ["Sam Doe, 612 345 678", ["612345678"]],
    ["Sam Doe (sister), 333 1234567", ["3331234567"]],
    ["Sam 01 02 19 80 44", ["0102198044"]],
    ["Sam +49 30 12 1980 34", ["+493012198034"]],
  ])("reads %s", (line, expected) => {
    expect(dials(line)).toEqual(expected);
  });

  it.each([
    "Sam, born 01.02.1980",
    "Sam 01/02/1980",
    "Sam 01-02-1980",
    "Sam, 1. 2. 1980",
    "Sam 01 02 1980",
    "Sam, 01021980",
    "Sam, 1980-02-01",
    "Sam, 19800201",
    "Sam, 01.02.80",
    "Sam, 08:30",
    "Sam 08:00-12:30",
    "Sam 08.00-12.00",
    "Sam 0800-1200",
    "Sam, room 101",
    "Sam, 112",
    "012",
    "",
  ])("finds nothing to dial in %j", (line) => {
    expect(dials(line)).toEqual([]);
  });

  it("keeps a date or a time beside a number out of it", () => {
    expect(dials("Sam 01.02.1980 +49 170 1234567")).toEqual(["+491701234567"]);
    expect(dials("Sam +49 170 1234567 01.02.1980")).toEqual(["+491701234567"]);
    expect(dials("Sam 0170 1234567 08:30")).toEqual(["01701234567"]);
    expect(dials("Sam 030 1234567 8-12 Uhr")).toEqual(["0301234567"]);
  });
});

it("reads the first phone number, one line at a time", () => {
  expect(firstPhoneNumber("Sam, room 101\n+44 20 7946 0000")).toBe(
    "+442079460000",
  );
  expect(firstPhoneNumber("no number here")).toBeNull();
  expect(firstPhoneNumber(null)).toBeNull();
});

it("cuts a line at its numbers without losing a character", () => {
  const line = "Sam: 030 1234567, then 0170 7654321 (evenings)";
  const segments = phoneSegments(line);
  expect(segments.map((s) => s.text).join("")).toBe(line);
  expect(segments.map((s) => s.dial)).toEqual([
    undefined,
    "0301234567",
    undefined,
    "01707654321",
    undefined,
  ]);
});
