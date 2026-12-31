/**
 * Importing a list whose doses an earlier version already stored at the wrong
 * times: a question comes first, and only its yes imports.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { IntakeImportDialog } from "../intake-import-dialog";

const PATH = /\/intake\/import$/;
const CHECK = /\/intake\/import\?dryRun=1$/;
const STATUS = "/api/medications/med-1/intake/import/job-1/status";
const LIST = '[{"datum":"2026-02-14","uhrzeit":"10:27:43"}]';
const WARNING = /already stored at other times/;

let api: FetchStub;

beforeEach(() => {
  api = stubFetch()
    .on("POST", PATH, {
      status: 202,
      data: { jobId: "job-1", status: "queued", statusUrl: STATUS },
    })
    .on("GET", STATUS, {
      data: {
        status: "done",
        progress: { processed: 1, total: 1, imported: 1 },
        result: { imported: 1, skipped: 0, skipReasons: [] },
      },
    });
});

async function openWith(repeatsEarlierImport: boolean) {
  api.on("POST", CHECK, { data: { repeatsEarlierImport } });
  await renderWithApp(
    <IntakeImportDialog medicationId="med-1" onClose={() => {}} />,
  );
  await userEvent.fill(page.getByRole("textbox"), LIST);
  await userEvent.click(page.getByRole("button", { name: "Import" }));
}

describe("importing a list again", () => {
  it("asks first, and imports only after the yes", async () => {
    await openWith(true);
    const question = page.getByRole("alertdialog");
    await expect.element(question.getByText(WARNING)).toBeVisible();
    expect(api.calls("POST", PATH)).toHaveLength(0);

    await userEvent.click(question.getByRole("button", { name: "Import" }));
    await expect.poll(() => api.calls("POST", PATH).length).toBe(1);
    await expect.element(page.getByText(WARNING)).not.toBeInTheDocument();
  });

  it("imports nothing on Cancel and asks again the next time", async () => {
    await openWith(true);
    const question = page.getByRole("alertdialog");
    await userEvent.click(question.getByRole("button", { name: "Cancel" }));
    await expect.element(question).not.toBeInTheDocument();
    await expect.element(page.getByRole("textbox")).toHaveValue(LIST);
    await userEvent.click(page.getByRole("button", { name: "Import" }));
    await expect.element(question.getByText(WARNING)).toBeVisible();
    expect(api.calls("POST", PATH)).toHaveLength(0);
  });

  it("imports at once when nothing would double", async () => {
    await openWith(false);
    await expect.poll(() => api.calls("POST", PATH).length).toBe(1);
    expect(page.getByText(WARNING).elements()).toHaveLength(0);
  });
});
