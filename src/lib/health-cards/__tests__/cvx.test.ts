import { describe, expect, it } from "vitest";

import { VACCINE_CATALOG } from "@/lib/vaccinations/vaccine-catalog";

import { CVX_BY_SLUG, cvxForSlug } from "../cvx";

describe("catalogue slug to CVX", () => {
  it("maps only slugs the catalogue has", () => {
    const slugs = new Set(VACCINE_CATALOG.map((e) => e.slug));
    for (const slug of Object.keys(CVX_BY_SLUG)) {
      expect(slugs.has(slug), slug).toBe(true);
    }
  });

  it("uses CVX codes of one to three digits", () => {
    for (const code of Object.values(CVX_BY_SLUG)) {
      expect(code).toMatch(/^\d{2,3}$/);
    }
  });

  it("answers null for a slug without a code and for no slug", () => {
    expect(cvxForSlug("diphtheria")).toBeNull();
    expect(cvxForSlug(null)).toBeNull();
    expect(cvxForSlug("__proto__")).toBeNull();
    expect(cvxForSlug("tdap")).toBe("115");
  });

  it("covers every catalogue entry with CVX or ATC", () => {
    for (const entry of VACCINE_CATALOG) {
      expect(cvxForSlug(entry.slug) ?? entry.atc, entry.slug).toBeTruthy();
    }
  });
});
