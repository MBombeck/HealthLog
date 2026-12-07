import { expect, test } from "./setup/test";
import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";
import { settleLocaleSync } from "./setup/locale-sync";

/**
 * Giving a marker without a unit its first unit while numbers are linked.
 *
 * The numbers take the unit and keep it, so the server asks first (409
 * `biomarkers.unit.confirmStamp` with how many) and the editor puts the
 * question with that count. Only a yes sends the edit again, with
 * `confirmUnitStamp: true`. The marker list and the edit are mocked, so the
 * shared account keeps the markers the other labs specs count.
 */
const MARKER = {
  id: "e2e-unitless",
  name: "Eosinophils (stamp)",
  unit: "",
  lowerBound: null,
  upperBound: null,
  panel: null,
  analyteKey: null,
  hasContext: false,
  context: null,
  aliases: [],
  hidden: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

test.describe("first unit of a marker that holds numbers", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  test.beforeEach(async ({ context }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    await context.addCookies([
      { name: "healthlog-locale", value: "en", url: baseURL },
    ]);
  });

  test("asks with the count, and sends the edit again only on a yes", async ({
    page,
  }) => {
    await page.route("**/api/biomarkers", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              data: { biomarkers: [MARKER], customPanels: [] },
              error: null,
            }),
          })
        : route.continue(),
    );
    const puts: Array<Record<string, unknown>> = [];
    await page.route(`**/api/biomarkers/${MARKER.id}`, (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      const body = route.request().postDataJSON() as Record<string, unknown>;
      puts.push(body);
      return body.confirmUnitStamp === true
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              data: { ...MARKER, unit: "10^3/µL" },
              error: null,
            }),
          })
        : route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({
              data: null,
              error:
                "Giving this biomarker a unit relabels its readings; confirm first",
              meta: {
                errorCode: "biomarkers.unit.confirmStamp",
                readingCount: 12,
              },
            }),
          });
    });

    // Settle the page before the first click. On `domcontentloaded` the
    // click on "Edit" fell into hydration's wake (the locale write and the
    // RSC prefetch rounds still in flight), and the sheet opened in the DOM
    // while the page drew no further frame, so the checkbox never became
    // "stable". Wait for the load, the tab's locale write, and the sheet to
    // be open and at rest.
    await page.goto("/settings/modules/labs", { waitUntil: "load" });
    await settleLocaleSync(page);
    await page
      .getByRole("listitem")
      .filter({ hasText: MARKER.name })
      .getByRole("button", { name: "Edit" })
      .click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toHaveAttribute("data-state", "open");
    await sheet.evaluate((el) =>
      Promise.all(
        el
          .getAnimations({ subtree: true })
          .map((a) => a.finished.catch(() => undefined)),
      ).then(() => undefined),
    );
    await page.getByRole("checkbox", { name: /No unit/ }).uncheck();
    await page.locator("#biomarker-unit").fill("10^3/µL");
    await page.getByRole("button", { name: "Save biomarker" }).click();

    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("10^3/µL");
    await expect(dialog).toContainText("All 12 values");
    expect(puts).toHaveLength(1);
    expect(puts[0].confirmUnitStamp).toBeUndefined();

    // Cancel sends nothing.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(puts).toHaveLength(1);

    await page.getByRole("button", { name: "Save biomarker" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Set unit" })
      .click();
    await expect.poll(() => puts.length).toBe(3);
    expect(puts[2]).toMatchObject({ unit: "10^3/µL", confirmUnitStamp: true });
  });
});
