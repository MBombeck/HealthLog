import { describe, expect, it } from "vitest";

import {
  EMPTY_CONTACT,
  formatContacts,
  formatContactLine,
  parseContactLine,
  parseContacts,
} from "../contact-lines";
import { phoneNumbersIn } from "../phone-numbers";

const fields = (line: string) => {
  const { name, relation, phone } = parseContactLine(line);
  return [name, relation, phone];
};

describe("emergency contact lines", () => {
  it.each([
    [
      "Sam Doe (brother), +49 170 0000000",
      ["Sam Doe", "brother", "+49 170 0000000"],
    ],
    ["Sam Doe: 030 1234567", ["Sam Doe", "", "030 1234567"]],
    ["Sam Doe 612, 612 345 678", ["Sam Doe 612, 612 345 678", "", ""]],
    ["Sam Doe, 612 345 678", ["Sam Doe", "", "612 345 678"]],
    ["+49 170 0000000", ["", "", "+49 170 0000000"]],
    ["Duty desk, 112", ["Duty desk", "", "112"]],
    ["Sam, 01.02.1980", ["Sam, 01.02.1980", "", ""]],
    // Two numbers stand together in the phone field.
    [
      "Sam 030 1234567 / 0170 7654321",
      ["Sam", "", "030 1234567 / 0170 7654321"],
    ],
    [
      "Sam (GP), 030 1234567, 0170 7654321",
      ["Sam", "GP", "030 1234567, 0170 7654321"],
    ],
    // Words between or after them: the line stays whole.
    [
      "Sam 030 1234567, Alex 0170 7654321",
      ["Sam 030 1234567, Alex 0170 7654321", "", ""],
    ],
    [
      "Call Sam 030 1234567 after six",
      ["Call Sam 030 1234567 after six", "", ""],
    ],
  ])("splits %s", (line, expected) => {
    expect(fields(line)).toEqual(expected);
  });

  it("writes back exactly what nobody edited", () => {
    const text =
      "  Sam:030 1234567\nfree words, 12 of them\nRiver (GP) - 0170 7654321";
    expect(formatContacts(parseContacts(text))).toBe(text);
  });

  it("keeps the other lines when one is edited, added or removed", () => {
    const [sam, river] = parseContacts("Sam:030 1234567\nRiver 0170 7654321");
    const edited = { ...sam, relation: "brother", stored: null };
    expect(formatContacts([edited, river])).toBe(
      "Sam (brother), 030 1234567\nRiver 0170 7654321",
    );
    expect(formatContacts([sam, river, EMPTY_CONTACT])).toBe(
      "Sam:030 1234567\nRiver 0170 7654321",
    );
  });

  it("reads back what the form wrote, the number to dial included", () => {
    for (const phone of [
      "+49 170 0000000",
      "030 1234567",
      "612 345 678",
      "555-010-9999",
    ]) {
      const contact = {
        name: "Sam Doe",
        relation: "brother",
        phone,
        stored: null,
      };
      const line = formatContactLine(contact);
      expect(parseContactLine(line)).toEqual({ ...contact, stored: line });
      expect(phoneNumbersIn(line)).toHaveLength(1);
    }
    const two = "Sam Doe, 030 1234567 / 0170 7654321";
    expect(formatContactLine({ ...parseContactLine(two), stored: null })).toBe(
      two,
    );
  });
});
