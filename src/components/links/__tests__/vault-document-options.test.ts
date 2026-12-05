import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  documentOptionsWithSuggestions,
  isNearAnchor,
  linkedDocumentOption,
  type VaultDocument,
} from "../vault-document-options";

function doc(
  id: string,
  documentDate: string | null,
  extra: Partial<VaultDocument> = {},
): VaultDocument {
  return {
    id,
    title: `Doc ${id}`,
    filename: null,
    documentDate,
    reportDate: null,
    createdAt: "2026-01-01T10:00:00.000Z",
    ...extra,
  };
}

const LABELS = {
  suggested: "Suggested",
  month: (iso: string) => iso.slice(0, 7),
  calendarDate: (iso: string) => `day ${iso.slice(0, 10)}`,
  date: (iso: string) => `instant ${iso}`,
};

describe("isNearAnchor", () => {
  const anchor = "2026-05-10T00:00:00.000Z";
  it("is inclusive at seven days either side", () => {
    expect(isNearAnchor("2026-05-03", anchor)).toBe(true);
    expect(isNearAnchor("2026-05-17", anchor)).toBe(true);
    expect(isNearAnchor("2026-05-02", anchor)).toBe(false);
    expect(isNearAnchor("2026-05-18", anchor)).toBe(false);
  });
  it("never matches without an anchor or a date", () => {
    expect(isNearAnchor(null, anchor)).toBe(false);
    expect(isNearAnchor("2026-05-10", null)).toBe(false);
  });
});

describe("documentOptionsWithSuggestions", () => {
  it("offers the WHOLE vault, not only the documents near the record's date", () => {
    // A childhood record dated years before the dose it also covers is the
    // case the old picker could not reach.
    const options = documentOptionsWithSuggestions(
      [doc("near", "2026-05-12"), doc("old", "1991-03-01")],
      "2026-05-10T00:00:00.000Z",
      LABELS,
    );
    expect(options.map((o) => o.id)).toEqual(["near", "old"]);
  });

  it("puts the documents within the window on top under one suggestion group", () => {
    const options = documentOptionsWithSuggestions(
      [
        doc("recent", "2026-09-01"),
        doc("near", "2026-05-12"),
        doc("old", "1991-03-01"),
      ],
      "2026-05-10T00:00:00.000Z",
      LABELS,
    );
    expect(options[0]).toMatchObject({
      id: "near",
      group: { key: "suggested", label: "Suggested" },
    });
    expect(options.slice(1).map((o) => o.id)).toEqual(["recent", "old"]);
    expect(options[1]!.group).toEqual({ key: "2026-09", label: "2026-09" });
  });

  it("reads a report date when the filing date is missing", () => {
    const options = documentOptionsWithSuggestions(
      [doc("lab", null, { reportDate: "2026-05-09" })],
      "2026-05-10T00:00:00.000Z",
      LABELS,
    );
    expect(options[0]!.group?.key).toBe("suggested");
  });

  it("without an anchor keeps the plain month grouping", () => {
    const options = documentOptionsWithSuggestions(
      [doc("a", "2026-05-12")],
      null,
      LABELS,
    );
    expect(options[0]!.group?.key).toBe("2026-05");
  });
});

describe("document dates", () => {
  it("reads a filing date as a calendar date and only the upload fallback as an instant", () => {
    const [filed, bare] = documentOptionsWithSuggestions(
      [
        doc("filed", "2026-05-12"),
        doc("bare", null, { createdAt: "2026-05-12T23:30:00.000Z" }),
      ],
      null,
      LABELS,
    );
    expect(filed!.dateLabel).toBe("day 2026-05-12");
    expect(bare!.dateLabel).toBe("instant 2026-05-12T23:30:00.000Z");
  });

  it("names the month from mid-month, so the 1st never reads as the month before", () => {
    const [first] = documentOptionsWithSuggestions(
      [doc("first", "2026-05-01")],
      null,
      LABELS,
    );
    expect(first!.group).toEqual({ key: "2026-05", label: "2026-05" });
  });

  it("formats a linked document's date with the calendar formatter it is given", () => {
    const option = linkedDocumentOption(
      { id: "d1", label: "MRI report", date: "2026-05-12T00:00:00.000Z" },
      LABELS.calendarDate,
    );
    expect(option!.dateLabel).toBe("day 2026-05-12");
  });

  it("every linked-document chip is built with the calendar formatter", () => {
    const root = join(process.cwd(), "src");
    const calls: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "__tests__" && name !== "generated") walk(path);
        } else if (/\.tsx?$/.test(name)) {
          const source = readFileSync(path, "utf8");
          for (const m of source.matchAll(
            /linkedDocumentOption\(\s*link,\s*([^)]*?)\s*\)/g,
          )) {
            calls.push(`${path.slice(root.length + 1)}: ${m[1]}`);
          }
        }
      }
    };
    walk(root);
    // Three surfaces link vault documents today; an empty match set would
    // mean the matcher drifted, not that the rule holds.
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.filter((c) => !c.endsWith(": calendarDate"))).toEqual([]);
  });
});

describe("fetchVaultPage", () => {
  it("asks for one page the list route accepts and hands back its cursor", async () => {
    const { documentListQuerySchema } =
      await import("@/lib/validations/inbound-documents");
    const apiFetch = await import("@/lib/api/api-fetch");
    const urls: string[] = [];
    const spy = vi
      .spyOn(apiFetch, "apiGet")
      .mockImplementation(async (url: string) => {
        urls.push(url);
        return {
          documents: [doc("a", "2026-05-01")],
          nextCursor: "a",
        } as never;
      });
    try {
      const { fetchVaultPage } = await import("../vault-document-options");
      const page = await fetchVaultPage({
        direction: "older",
        pivot: "2026-05-17T23:59:59.999Z",
        term: "",
        cursor: "z",
        locale: "en",
        timeZone: "UTC",
      });
      expect(page.items.map((d) => d.id)).toEqual(["a"]);
      expect(page.next).toBe("a");
      const params = Object.fromEntries(
        new URL(urls[0]!, "http://local").searchParams,
      );
      expect(documentListQuerySchema.safeParse(params).success).toBe(true);
      expect(params).toMatchObject({ cursor: "z", to: "2026-05-17" });
    } finally {
      spy.mockRestore();
    }
  });
});
