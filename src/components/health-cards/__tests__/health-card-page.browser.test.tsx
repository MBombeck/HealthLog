/**
 * The health card page lists lab readings as every lab page writes them, and
 * says when one of its two lists could not be read while the other stays
 * usable.
 */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { HealthCardPage } from "../health-card-page";

const lab = (id: string, analyte: string, value: number, unit: string) => ({
  id,
  analyte,
  value,
  valueText: null,
  sourceValue: null,
  unit,
  takenAt: "2026-10-05T08:00:00.000Z",
});

const status = { data: { issuer: "https://health.example", refusal: null } };

it("writes a lab value with its unit as the lab pages do", async () => {
  stubFetch()
    .on("GET", "/api/health-cards", status)
    .on("GET", "/api/vaccinations", {
      data: { vaccinations: [], renewals: [] },
      meta: { total: 0 },
    })
    .on("GET", "/api/labs", {
      data: {
        results: [lab("l1", "INR", 2.5, "1"), lab("l2", "RBC", 4.7, "10^6/µL")],
        meta: { total: 2, limit: 500, offset: 0 },
      },
    });
  const { screen } = await renderWithApp(<HealthCardPage from="labs" />);
  await screen.getByRole("button", { name: /Lab/ }).first().click();

  await expect.element(screen.getByText("INR")).toBeVisible();
  const text = document.body.textContent ?? "";
  expect(text).toContain("4.7 10⁶/µL");
  expect(text).not.toContain("10^6");
  expect(text).toMatch(/2\.5(?!\s*1)/);
});

it("says which list could not be read and keeps the other", async () => {
  const net = stubFetch()
    .on("GET", "/api/health-cards", status)
    .on("GET", "/api/vaccinations", { status: 500, error: "boom" })
    .on("GET", "/api/labs", {
      data: {
        results: [lab("l1", "INR", 2.5, "1")],
        meta: { total: 1, limit: 500, offset: 0 },
      },
    });
  await renderWithApp(<HealthCardPage from="labs" />);

  await expect
    .poll(() =>
      document.querySelector('[data-slot="health-card-vaccinations-error"]'),
    )
    .toBeTruthy();
  expect(
    document.querySelector('[data-slot="health-card-labs-error"]'),
  ).toBeNull();
  expect(
    document.querySelectorAll('[data-slot="health-card-rows"] button').length,
  ).toBeGreaterThan(1);
  expect(net.calls("GET", "/api/vaccinations").length).toBeGreaterThan(0);
});

it("asks nothing of a module that is switched off", async () => {
  const net = stubFetch()
    .on("GET", "/api/health-cards", status)
    .on("GET", "/api/labs", { status: 500, error: "boom" });
  await renderWithApp(<HealthCardPage from="labs" />, {
    user: { modules: { vaccinations: false } },
  });
  await expect
    .poll(() => document.querySelector('[data-slot="health-card-labs-error"]'))
    .toBeTruthy();
  expect(net.calls("GET", "/api/vaccinations")).toEqual([]);
});
