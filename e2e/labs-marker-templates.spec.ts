import { expect, test } from "./setup/test";
import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * The ready-made markers for an eye test and a hearing test.
 *
 * They are offered where every other common marker is: the "start from a
 * common marker" list of the marker form. Picking one fills the form and
 * nothing else; the spec never saves, so the shared account keeps the
 * markers the other labs specs count.
 */
test.describe("eye and hearing test markers in the marker form", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  test.beforeEach(async ({ context }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    await context.addCookies([
      { name: "healthlog-locale", value: "de", url: baseURL },
    ]);
  });

  test("fills the form from a hearing threshold and from a visual acuity", async ({
    page,
  }) => {
    let writes = 0;
    page.on("request", (request) => {
      if (
        request.url().includes("/api/biomarkers") &&
        request.method() !== "GET"
      ) {
        writes += 1;
      }
    });

    await page.goto("/settings/modules/labs", {
      waitUntil: "domcontentloaded",
    });
    await page.getByRole("button", { name: "Hinzufügen" }).first().click();

    const seed = page.locator("#biomarker-seed");
    await seed.click();
    await expect(page.getByRole("group", { name: "Sehtest" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Hörtest" })).toBeVisible();
    await expect(
      page.getByRole("group", { name: "Hörtest" }).getByRole("option"),
    ).toHaveCount(12);
    await page
      .getByRole("option", { name: "Hörschwelle 1000 Hz, rechtes Ohr" })
      .click();

    // The name is typed with an ordinary space, as a person would type it.
    await expect(page.locator("#biomarker-name")).toHaveValue(
      "Hörschwelle 1000 Hz, rechtes Ohr",
    );
    await expect(page.locator("#biomarker-unit")).toHaveValue("dB HL");
    await expect(page.locator("#biomarker-lower")).toHaveValue("");
    await expect(page.locator("#biomarker-upper")).toHaveValue("20");
    await expect(page.locator("#biomarker-panel")).toHaveValue("Hörtest");

    await seed.click();
    await expect(
      page.getByRole("group", { name: "Sehtest" }).getByRole("option"),
    ).toHaveCount(13);
    await page.getByRole("option", { name: "Visus, linkes Auge" }).click();
    await expect(page.locator("#biomarker-name")).toHaveValue(
      "Visus, linkes Auge",
    );
    // A decimal acuity has no unit: the box is ticked and the field rests.
    await expect(page.locator("#biomarker-unit")).toBeDisabled();
    await expect(page.locator("#biomarker-upper")).toHaveValue("");
    await expect(page.locator("#biomarker-panel")).toHaveValue("Sehtest");

    // Axis, ADD and PD (#1786) carry their unit and no window.
    await seed.click();
    await page.getByRole("option", { name: "Achse, rechtes Auge" }).click();
    await expect(page.locator("#biomarker-unit")).toHaveValue("°");
    await expect(page.locator("#biomarker-upper")).toHaveValue("");
    await seed.click();
    await page
      .getByRole("option", { name: "Pupillendistanz (PD), beide Augen" })
      .click();
    await expect(page.locator("#biomarker-unit")).toHaveValue("mm");

    expect(writes).toBe(0);
  });
});
