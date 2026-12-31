/**
 * Imaging exams (#1672), end to end, through stable `data-slot` attributes.
 *
 *   1. Record — the sheet saves an exam and its row reads back on the page.
 *   2. Edit and delete — the row opens its sheet; delete behind "⋯" removes it.
 *   3. Module off — the nav entry goes and a direct visit shows the notice.
 *   4. a11y — axe over the list and the open sheet, serious/critical only.
 *   5. A file's chip in an unsaved form asks before it leaves for the vault.
 *   6. A file uploaded into a discarded form leaves the vault again; one
 *      uploaded before the day changed follows the day the exam is saved on.
 *
 * Single-account and serial, like the vaccinations spec: the reset would race
 * a sibling worker.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";
import { ensureImagingModuleOn, resetImaging } from "./setup/imaging-fixture";

test.beforeEach(async () => {
  await resetImaging();
  await ensureImagingModuleOn();
});

test.afterAll(async () => {
  await resetImaging();
});

test.describe.configure({ mode: "serial" });

async function seedExam(page: Page): Promise<string> {
  // Written from the page so the browser's own connection carries the POST.
  const id = await page.evaluate(async () => {
    const res = await fetch("/api/imaging", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        modality: "MRI",
        performedAt: "2026-05-14T00:00:00.000Z",
        side: "LEFT",
        bodyPart: "Knee",
        facility: "Radiology",
        conclusion: "Small meniscus tear",
      }),
    });
    return res.status === 201
      ? ((await res.json()) as { data: { id: string } }).data.id
      : null;
  });
  expect(id, "the exam was written").toBeTruthy();
  return id!;
}

/** A PDF no earlier upload holds, so the vault files it anew. */
function uniquePdf(marker: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n%${marker}-${Date.now()}-${Math.random()}\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n`,
  );
}

/** Open the add sheet and upload one file into it; the new document's id. */
async function addSheetWithUpload(page: Page, marker: string): Promise<string> {
  await page.goto("/imaging");
  const add = page.locator(
    '[data-slot="list-group-add"] [data-slot="list-item-action"]',
  );
  await expect(add).toBeVisible({ timeout: 15_000 });
  await add.click();
  await page.locator('[data-slot="imaging-upload-input"]').setInputFiles([
    {
      name: `${marker}.pdf`,
      mimeType: "application/pdf",
      buffer: uniquePdf(marker),
    },
  ]);
  const chip = page.locator('[data-slot="imaging-document-chip-open"]');
  await expect(chip).toHaveCount(1, { timeout: 15_000 });
  const href = (await chip.getAttribute("href")) ?? "";
  const id = new URL(href, "http://x").searchParams.get("doc");
  expect(id, "the upload names its document").toBeTruthy();
  return id!;
}

/** The vault's answer for one document: 200 live, 404 gone. */
async function documentState(
  page: Page,
  id: string,
): Promise<{ status: number; documentDate: string | null }> {
  return page.evaluate(async (docId) => {
    const res = await fetch(`/api/documents/inbound/${docId}`);
    if (res.status !== 200) return { status: res.status, documentDate: null };
    const body = (await res.json()) as {
      data: { documentDate: string | null };
    };
    return { status: 200, documentDate: body.data.documentDate };
  }, id);
}

async function expectNoSeriousAxe(page: Page): Promise<void> {
  await page.waitForTimeout(400);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(blocking.map((v) => v.id)).toEqual([]);
}

test.describe("imaging exams", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test("an exam recorded in the sheet reads back as a row", async ({
    page,
  }) => {
    await page.goto("/imaging");
    const add = page.locator(
      '[data-slot="list-group-add"] [data-slot="list-item-action"]',
    );
    await expect(add).toBeVisible({ timeout: 15_000 });
    await add.click();

    await page.locator('[data-slot="imaging-modality"]').click();
    await page.getByRole("option").nth(1).click();
    await page.locator("#imaging-body-part").fill("Lumbar spine");
    await page.locator("#imaging-conclusion").fill("No disc herniation");
    const save = page.locator('[data-slot="imaging-save"]');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(save).toBeHidden({ timeout: 15_000 });

    await expect(page.locator('[data-slot="imaging-row"]')).toHaveCount(1, {
      timeout: 15_000,
    });
  });

  test("a row opens its sheet and delete removes the exam", async ({
    page,
  }) => {
    await page.goto("/imaging");
    const id = await seedExam(page);
    await page.reload();
    const row = page.locator(`[data-exam-id="${id}"]`);
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.locator('[data-slot="list-item-action"]').click();
    await expect(page.locator("#imaging-conclusion")).toHaveValue(
      "Small meniscus tear",
    );
    await page.locator('[data-slot="imaging-more"]').click();
    await page.getByRole("menuitem").first().click();
    await page.locator('[data-slot="imaging-delete-confirm"]').click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('[data-slot="list-group-add"]')).toBeVisible();
  });

  test("turning the module off drops the nav entry and the direct visit shows the notice", async ({
    page,
  }) => {
    // The link opens the group the switch sits in.
    await page.goto("/settings/modules#module-imaging");
    const toggle = page.locator("#module-toggle-imaging");
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(page.locator('[data-tour-id="nav-imaging"]')).toHaveCount(0);

    await page.goto("/imaging");
    await expect(page.locator('[data-slot="module-off-turn-on"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('[data-slot="imaging-page"]')).toHaveCount(0);
  });

  test("a file's chip in an unsaved form asks before it leaves for the vault", async ({
    page,
  }) => {
    await addSheetWithUpload(page, "chip-guard");
    await page.locator("#imaging-body-part").fill("Knee");
    const chip = page.locator('[data-slot="imaging-document-chip-open"]');

    // Keep editing: the form stays, nothing navigated.
    await chip.click();
    const question = page.getByRole("alertdialog");
    await expect(question).toBeVisible();
    await question.getByRole("button").first().click();
    await expect(question).toBeHidden();
    await expect(page).toHaveURL(/\/imaging$/);
    await expect(page.locator("#imaging-body-part")).toHaveValue("Knee");

    // Discard: the sheet closes and the file opens in the vault.
    await chip.click();
    await expect(question).toBeVisible();
    await question.getByRole("button").last().click();
    await expect(page).toHaveURL(/\/documents\?doc=/, { timeout: 15_000 });
  });

  test("a file uploaded into a discarded form leaves the vault again", async ({
    page,
  }) => {
    const id = await addSheetWithUpload(page, "discard");
    expect((await documentState(page, id)).status).toBe(200);

    // Escape asks; Discard closes the form and takes the upload with it.
    await page.keyboard.press("Escape");
    const question = page.getByRole("alertdialog");
    await expect(question).toBeVisible();
    await question.getByRole("button").last().click();
    await expect(page.locator('[data-slot="imaging-form"]')).toBeHidden();
    await expect
      .poll(async () => (await documentState(page, id)).status, {
        timeout: 15_000,
      })
      .toBe(404);
    await expect(page.locator('[data-slot="imaging-row"]')).toHaveCount(0);
  });

  test("a file uploaded before the day changed follows the day the exam is saved on", async ({
    page,
  }) => {
    const id = await addSheetWithUpload(page, "follow");
    await page.locator('[data-slot="imaging-modality"]').click();
    await page.getByRole("option").nth(1).click();
    // The field commits a clean ISO string whatever the locale's order is.
    const day = page
      .locator(
        '[data-slot="imaging-form"] [data-slot="date-field"] input[type="text"]',
      )
      .first();
    await day.fill("2025-03-14");
    await day.press("Enter");
    const save = page.locator('[data-slot="imaging-save"]');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(save).toBeHidden({ timeout: 15_000 });
    await expect
      .poll(async () => (await documentState(page, id)).documentDate, {
        timeout: 15_000,
      })
      .toMatch(/^2025-03-14/);
  });

  test("the list and the sheet carry no serious accessibility violations", async ({
    page,
  }) => {
    await page.goto("/imaging");
    await seedExam(page);
    await page.reload();
    await expect(page.locator('[data-slot="imaging-row"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expectNoSeriousAxe(page);
    await page
      .locator('[data-slot="imaging-row"] [data-slot="list-item-action"]')
      .click();
    await expect(page.locator('[data-slot="imaging-form"]')).toBeVisible();
    await expectNoSeriousAxe(page);
  });
});
