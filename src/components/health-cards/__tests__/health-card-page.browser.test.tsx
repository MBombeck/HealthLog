/**
 * The health card page lists lab readings as every lab page writes them, and
 * says when one of its two lists could not be read while the other stays
 * usable.
 */
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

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

it("names the vaccinations no card can carry, once each, and offers the rest", async () => {
  const dose = (
    id: string,
    slug: string | null,
    vaccineName: string | null,
  ) => ({
    id,
    occurredAt: "2025-10-01T12:00:00.000Z",
    antigenSlug: slug,
    vaccineName,
    customVaccine: null,
    catalogEntry: slug ? { slug, atc: "J07AM01", category: "standard" } : null,
  });
  stubFetch()
    .on("GET", "/api/health-cards", status)
    .on("GET", "/api/vaccinations", {
      data: {
        vaccinations: [
          dose("v1", "tetanus", null),
          dose("v2", "diphtheria", null),
          dose("v3", "diphtheria", null),
          dose("v4", null, "From the old card"),
        ],
        renewals: [],
      },
      meta: { total: 4 },
    });
  const { screen } = await renderWithApp(
    <HealthCardPage from="vaccinations" />,
    { user: { modules: { labs: false } } },
  );
  await expect
    .element(
      screen.getByText("Not possible on a card: Diphtheria, From the old card"),
    )
    .toBeVisible();
  await expect.element(screen.getByText("0 of 1")).toBeVisible();
});

it("announces the finished code to a screen reader", async () => {
  stubFetch()
    .on("GET", "/api/health-cards", status)
    .on("GET", "/api/labs", {
      data: {
        results: [lab("l1", "INR", 2.5, "1")],
        meta: { total: 1, limit: 500, offset: 0 },
      },
    })
    .on("POST", "/api/health-cards", {
      data: { jws: "a.b.c", qr: ["shc:/5676"] },
    });
  const { screen } = await renderWithApp(<HealthCardPage from="labs" />, {
    user: { modules: { vaccinations: false } },
  });
  await screen.getByRole("button", { name: /Lab/ }).first().click();
  await screen.getByRole("checkbox", { name: "INR" }).click();
  await userEvent.keyboard("{Escape}");
  // The region is there before the code is: one that arrives with its
  // content is not announced.
  const region = document.querySelector('[data-slot="health-card-status"]');
  expect(region?.getAttribute("role")).toBe("status");
  expect(region?.textContent).toBe("");

  await screen.getByRole("button", { name: "Create card" }).click();
  await expect
    .poll(() => document.querySelector('[data-slot="health-card-qr"] img'))
    .toBeTruthy();
  expect(document.contains(region)).toBe(true);
  expect(region?.textContent).toBe("QR code for Apple Health");
});
