import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { METRIC_CATALOG_ENTRIES } from "../metric-catalog";

function resolves(bundle: unknown, key: string): boolean {
  let node: unknown = bundle;
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object") return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

/**
 * The metric catalog offers "Connect a source" for a metric without readings
 * and the metric's own entry action for one only a person can log. Ketones
 * shipped without joining the manual list, so their row sent people to the
 * integrations page, where nothing delivers ketones.
 */
describe("metric catalog", () => {
  it("offers ketones as a manual entry, not a source to connect", () => {
    const ketones = METRIC_CATALOG_ENTRIES.find((e) => e.id === "ketones");
    expect(ketones).toBeDefined();
    expect(ketones?.connectable).toBe(false);
    expect(ketones?.manualHref).toBe("/measurements?add=BLOOD_KETONES");
    expect(ketones?.manualCtaKey).toBe("insights.bloodKetones.emptyState.cta");
  });

  it("gives every metric that cannot be connected a way to log it", () => {
    const manualOnly = METRIC_CATALOG_ENTRIES.filter(
      (e) => e.kind === "metric" && !e.connectable,
    );
    expect(manualOnly.length).toBeGreaterThan(0);
    for (const entry of manualOnly) {
      expect(entry.manualHref, entry.id).toBeTruthy();
      expect(entry.manualCtaKey, entry.id).toBeTruthy();
    }
  });

  // The catalog derives most source lines from a naming convention, so a
  // page whose key was never written showed the key itself (workouts did).
  it("resolves every key it renders in every locale", () => {
    expect(METRIC_CATALOG_ENTRIES.length).toBeGreaterThan(40);
    const missing: string[] = [];
    for (const locale of locales) {
      const bundle: unknown = JSON.parse(
        readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
      );
      for (const entry of METRIC_CATALOG_ENTRIES) {
        for (const key of [
          entry.nameKey,
          entry.sourceKey,
          entry.manualCtaKey,
        ]) {
          if (key && !resolves(bundle, key)) missing.push(`${locale}: ${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
