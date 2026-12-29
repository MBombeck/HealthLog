/**
 * An import takes a file from anybody with an account, so nothing in it is
 * opened with this server's keys. One field that did would hand the plaintext
 * of any stored ciphertext to whoever pasted it into a file. Sealed values
 * belong to the restore, behind the admin gate.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";

const files = readSourceFolder("src/lib/import", {
  floor: 20,
  include: (rel) => !rel.includes("__tests__"),
});

/** Every field an import schema declares: `label: z.string()`. */
const fields = files.flatMap(([rel, text]) =>
  [...text.matchAll(/\b(\w+)\s*:\s*z\b/g)].map((match) => ({
    rel,
    name: match[1],
  })),
);

describe("the import opens no ciphertext", () => {
  it("accepts no sealed column in an uploaded file", () => {
    expect(fields.length).toBeGreaterThan(40);
    expect(fields.filter(({ name }) => name.endsWith("Encrypted"))).toEqual([]);
  });

  it("never uses the restore's codec", () => {
    expect(
      files
        .filter(([, text]) => text.includes("@/lib/export/sealed-text"))
        .map(([rel]) => rel),
    ).toEqual([]);
  });
});
