/**
 * The emergency contacts as the form edits them. They are stored as one text,
 * one contact per line, which the apps, the report, the Wallet pass and the
 * card all read; this splits a line into its fields and writes it back.
 *
 * Nothing is lost on the way: a line that does not split stands whole in the
 * name field, and a line nobody edits is stored exactly as it was.
 */
import { phoneNumbersIn } from "./phone-numbers";

export interface ContactFields {
  name: string;
  relation: string;
  phone: string;
}

export interface ContactLine extends ContactFields {
  /** The stored line; null for a new or edited contact. */
  stored: string | null;
}

export const EMPTY_CONTACT: ContactLine = {
  name: "",
  relation: "",
  phone: "",
  stored: null,
};

/** "Duty desk, 112": too short to be read as a phone number, but one. */
const SHORT_NUMBER = /^(.*\S), (\d[\d ]{1,6}\d|\d{2})$/;

export function parseContactLine(stored: string): ContactLine {
  const line = stored.trim();
  const numbers = phoneNumbersIn(line);
  const [first] = numbers;
  // Several numbers stay together, as written, when nothing but separators
  // stands between and after them: "030 1234567 / 0170 7654321".
  const apart = numbers.every((number, i) =>
    /^[\s,;/|\-\u2013]*$/.test(line.slice(number.end, numbers[i + 1]?.start)),
  );
  let rest = line;
  let phone = "";
  if (first && apart && numbers.at(-1)!.end === line.length) {
    rest = line.slice(0, first.start).replace(/[\s,;:\-\u2013\u2014]+$/, "");
    phone = line.slice(first.start);
  } else if (numbers.length === 0) {
    const short = SHORT_NUMBER.exec(line);
    if (short && short[2].replace(/ /g, "").length <= 6) {
      [, rest, phone] = short;
    }
  }
  const named = /^(.*\S) \(([^()]+)\)$/.exec(rest);
  return {
    name: named ? named[1] : rest,
    relation: named ? named[2] : "",
    phone,
    stored,
  };
}

/** One contact as its line: "Sam Doe (brother), +49 170 0000000". */
export function formatContactLine(contact: ContactLine): string {
  if (contact.stored !== null) return contact.stored;
  const name = contact.name.trim();
  const relation = contact.relation.trim();
  const who = name && relation ? `${name} (${relation})` : name || relation;
  return [who, contact.phone.trim()].filter(Boolean).join(", ");
}

export function parseContacts(text: string): ContactLine[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map(parseContactLine);
}

export function formatContacts(contacts: readonly ContactLine[]): string {
  return contacts.map(formatContactLine).filter(Boolean).join("\n");
}
