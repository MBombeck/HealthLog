/**
 * What the scan commit sends: the scanned file is filed under the day the
 * confirmed rows share, and under no stated day when there is none to share.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock("@/lib/api/api-fetch", () => api);

import { useOcrCommit, type OcrCommitInput } from "../use-ocr-extract";

const file = new File(["scan"], "report.png", { type: "image/png" });

const row = (day: string) => ({
  analyte: "Zinc",
  value: 1,
  unit: "mg/L",
  takenAt: `${day}T12:00:00.000Z`,
});

async function commit(input: OcrCommitInput) {
  let save: ((input: OcrCommitInput) => Promise<unknown>) | undefined;
  function Probe() {
    save = useOcrCommit().mutateAsync;
    return null;
  }
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(Probe),
    ),
  );
  await save!(input);
}

/** The form fields of the one upload to the vault. */
function uploadedForm(): FormData {
  expect(api.apiFetch).toHaveBeenCalledTimes(1);
  const [url, init] = api.apiFetch.mock.calls[0];
  expect(url).toBe("/api/documents/inbound");
  return init.body as FormData;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.apiFetch.mockResolvedValue({ id: "doc-1" });
  api.apiPost.mockResolvedValue({ inserted: [] });
});

describe("useOcrCommit files the scan under the day of its rows", () => {
  it("states the day all rows share", async () => {
    const rows = [row("2026-03-04"), row("2026-03-04")];
    await commit({ rows, file });

    const form = uploadedForm();
    expect(form.get("documentDate")).toBe("2026-03-04");
    expect(form.get("kind")).toBe("LAB_RESULT");
    expect(api.apiPost).toHaveBeenCalledWith("/api/labs/ocr/commit", {
      rows,
      documentId: "doc-1",
    });
  });

  it("states no day when the rows were taken on two", async () => {
    await commit({ rows: [row("2026-03-04"), row("2026-03-05")], file });
    expect(uploadedForm().has("documentDate")).toBe(false);
  });

  it("states no day that is still to come", async () => {
    await commit({ rows: [row("2999-03-04")], file });
    expect(uploadedForm().has("documentDate")).toBe(false);
  });

  it("uploads nothing in text mode, where the image stays on the device", async () => {
    await commit({ rows: [row("2026-03-04")], file: null });
    expect(api.apiFetch).not.toHaveBeenCalled();
    expect(api.apiPost).toHaveBeenCalledTimes(1);
  });
});
