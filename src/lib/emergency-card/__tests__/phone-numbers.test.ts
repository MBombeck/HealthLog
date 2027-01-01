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
    // A group that starts with a zero is no second number.
    ["Sam 0044 20 7946 0000", ["00442079460000"]],
    ["Sam, +49 2361 5312 0345", ["+49236153120345"]],
    ["Sam, +43 664 1234 05678", ["+43664123405678"]],
    // Nor are two groups that look like hours the end of it.
    ["Sam +49 5151 1000-1200", ["+49515110001200"]],
    ["Sam +55 11 2123-1200", ["+551121231200"]],
    ["Sam +852 2123-1200", ["+85221231200"]],
    ["Desk 0800 1200-1300", ["080012001300"]],
    ["Sam 040 19801212", ["04019801212"]],
    // What stands after the number is not dialled along.
    ["Notdienst 0201 1234567 (24h)", ["02011234567"]],
    ["Notdienst 0201 1234567 24h", ["02011234567"]],
    ["Notdienst 0201 1234567 24/7", ["02011234567"]],
    ["Notdienst 0201 1234567 (24/7)", ["02011234567"]],
    ["Sam 0170 1234567 (2. Nummer)", ["01701234567"]],
    ["Sam 0170 1234567 (1)", ["01701234567"]],
    ["Sam 0170 1234567 (0201 7654321)", ["01701234567", "02017654321"]],
    ["Sam 0201 1234567 18 Uhr", ["02011234567"]],
    ["Sam 0201 1234567 9 bis 17 Uhr", ["02011234567"]],
    ["Sam 0201 1234567 80 Jahre", ["02011234567"]],
    ["Sam 0201 1234567 - 2. Stock", ["02011234567"]],
    ["Sam +41 79 155 74 89 - 2. Stock", ["+41791557489"]],
    ["Sam 0170 157 49 15 9 bis 17 Uhr", ["01701574915"]],
    ["Sam 0201 1234567 9am to 5pm", ["02011234567"]],
    ["Sam 01 23 45 67 89 Alex 0170 1234567", ["0123456789", "01701234567"]],
    ["Sam 1980 0170 1234567", ["01701234567"]],
    ["Sam 0170 1234567 1980", ["01701234567"]],
    // The place in a list is not dialled along either.
    ["1. 0170 1234567", ["01701234567"]],
    ["1.0170 1234567", ["01701234567"]],
    ["2. 02361 987654", ["02361987654"]],
    ["12. +49 170 1234567", ["+491701234567"]],
    ["1. 212-555-3004", ["2125553004"]],
    ["1. (030) 1234567", ["0301234567"]],
    ["01.23.45.67.89", ["0123456789"]],
    ["2 - 0170 1234567", ["01701234567"]],
    ["2/0170 1234567", ["01701234567"]],
    ["Sam 0201 1234567, 2. Stock", ["02011234567"]],
    ["Sam 0170 1234567 ext. 12", ["01701234567"]],
    ["Desk 0201-1234567-12", ["0201123456712"]],
    ["2) 02361 53-0", ["02361530"]],
    ["1) 0201 1230", ["02011230"]],
    ["(1) 0170 1234567", ["01701234567"]],
    // Pairs and triples go on to the last group.
    ["Sam Doe, 0151 12 34 56 78", ["015112345678"]],
    ["0176 12 34 56 78 Bruder", ["017612345678"]],
    ["Sam, 0170 12 34 56 7", ["01701234567"]],
    ["+49 151 12 34 56 78", ["+4915112345678"]],
    ["+49 170 12 34 56 7", ["+491701234567"]],
    ["+43 664 12 34 56 78", ["+4366412345678"]],
    ["0201 12 34 56 78", ["020112345678"]],
    ["02361 9 12 34 56", ["023619123456"]],
    ["0170 123 456 7", ["01701234567"]],
    ["030 123 456 7", ["0301234567"]],
    ["+41 79 123 456 7", ["+41791234567"]],
    ["0049 151 12 34 56 78", ["004915112345678"]],
    ["+49 (0) 151 12 34 56 78", ["+4915112345678"]],
    ["Sam 0151 12 34 56 78 / 0201 12 34 56", ["015112345678", "0201123456"]],
    ["Sam 0201 12 34 56 / 0151 12 34 56 78", ["0201123456", "015112345678"]],
    ["Sam 030 123 45 67 18 Uhr", ["0301234567"]],
    // Nor a year or minutes after a number in small groups.
    ["Sam 0170 123 45 67 1980", ["01701234567"]],
    ["Sam 0201 690630 1980", ["0201690630"]],
    ["Sam +41 79 139 50 09 1980", ["+41791395009"]],
    ["Sam +49 2361 5312 1980", ["+49236153121980"]],
    ["Sam 0170 123 45 67 45 min", ["01701234567"]],
    ["Sam 06 12 34 56 78 45 min away", ["0612345678"]],
    // A number of a country whose numbers begin with neither + nor 0.
    ["Sam 347 1234567", ["3471234567"]],
    ["Sam: 612 345 678", ["612345678"]],
    ["\u738b 13800138000", ["13800138000"]],
    ["Sam (11) 91234-5678", ["11912345678"]],
    ["Sam 8 (495) 123-45-67", ["84951234567"]],
    ["Sam 347 1234567 (24h)", ["3471234567"]],
    ["Sam 01 23 45 67 89 Alex", ["0123456789"]],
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
    // One number or two, hours or its end: not to be told, so not dialled.
    "Sam 0511 123 1200-1300",
    "Sam 030 1234 01021980",
    "Sam 0170 123 4567 80 guests",
    "Sam 0201 1234567 9-17",
    "Sam 0151 53 97 25 06 1980",
    "Sam 0170 76 26 04 2 1980",
    "2 0201 1230",
    "Sam 0201 12 34 56 7 Tage",
    // Another ending, an extension, a floor, a place in a list.
    "Sam 030 1234567 / 8",
    "Sam 030 1234567/68",
    "Sam 0201 1234567 - 2",
    "Sam 0201 1234567 -12",
    "Sam 0201 1234567 2",
    "Sam 0201 1234567 12",
    "2 212-555-3004",
    "Sam 0170 123 45 67 45 guests",
    "Sam 0176 123456 78 Alex",
    "Sam 12 01 02 1980",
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

describe("every digit typed, or nothing", () => {
  // A fixed sequence, so a failure names the same line on every run.
  let seed = 20261231;
  const digit = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return String(Math.floor(seed / 65536) % 10);
  };
  const FORMATS = [
    "+49 2361 ####-####",
    "+49 2361 #### ####",
    "+49 2361 53120-##",
    "+49 (0)170 #######",
    "+49 170 #######",
    "+49-170-#######",
    "0044 20 #### ####",
    "+44 20 #### ####",
    "+43 664 #### #####",
    "+41 79 ### ## ##",
    "+33 6 ## ## ## ##",
    "+1 555 ###-####",
    "+1 (555) ###-####",
    "+55 11 ####-####",
    "+55 11 9####-####",
    "+852 ####-####",
    "+39 347 #######",
    "+48 601 ### ###",
    "0170 #######",
    "0170/#######",
    "0151 ## ## ## ##",
    "0151 ## ## ## #",
    "0170 ### ### #",
    "+49 151 ## ## ## ##",
    "0049 151 ## ## ## ##",
    "+49 (0)151 ## ## ## ##",
    "0170 ### ## ##",
    "0170 #### ####",
    "0201 / ######",
    "(030) ########",
    "040 ########",
    "06 ## ## ## ##",
    "0800 ####-####",
    "555-###-####",
    "347 #######",
    "(11) 9####-####",
  ];
  const NOTES = [
    "",
    " (24h)",
    " 24/7",
    " 18 Uhr",
    " (2. Nummer)",
    " (1)",
    " 9 bis 17 Uhr",
    " - 2. Stock",
    " 80 Jahre",
    " 45 min",
  ];

  it.each(FORMATS)("%s", (format) => {
    let read = 0;
    const wrong: string[] = [];
    for (let i = 0; i < 600; i += 1) {
      const number = format.replace(/#/g, digit);
      const start = i % 2 ? "Sam" : "3.";
      const line = `${start} ${number}${NOTES[i % NOTES.length]}`;
      const whole = number.replace("(0)", "").replace(/[^\d+]/g, "");
      const got = dials(line);
      if (got.length === 0) {
        if (i % NOTES.length === 0) wrong.push(`${line} => nothing`);
        continue;
      }
      if (got.length === 1 && got[0] === whole) read += 1;
      else wrong.push(`${line} => ${got.join(" ")}`);
    }
    expect(wrong).toEqual([]);
    expect(read).toBeGreaterThan(540);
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

it("answers a page full of digits at once", () => {
  // Every group may start a number, so each one doubled the cuts to try.
  const line = Array(26).fill("0201123").join(" ");
  const text = Array(9).fill(line).join("\n");
  const from = performance.now();
  expect(firstPhoneNumber(text)).toBeNull();
  expect(phoneSegments(Array(200).fill("0201123").join(" "))).toHaveLength(1);
  expect(performance.now() - from).toBeLessThan(1000);
});
