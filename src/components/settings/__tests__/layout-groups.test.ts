/**
 * v1.25.11 (#148) — the shared Appearance group registry.
 *
 * `layout-groups` is the single source of truth consumed by BOTH the client
 * hub (`layout-section.tsx`) and the server subpage route
 * (`app/settings/layout/[module]/page.tsx`, via `LAYOUT_GROUP_IDS` in
 * `generateStaticParams()`). These tests pin the param → section mapping: the
 * id list (the statically-generated subpage params), the guard, the per-module
 * gate expectations, and that each group has a section body.
 */
import { describe, expect, it, vi } from "vitest";

// Stub the section components at the import boundary — each has its own test;
// here we only assert the registry's metadata + identity mapping, and we keep
// the heavy section trees out of the unit import graph.
vi.mock("../dashboard-section", () => ({ DashboardSection: () => null }));
vi.mock("../insights-section", () => ({ InsightsSection: () => null }));
vi.mock("../medications-section", () => ({ MedicationsSection: () => null }));
vi.mock("../labs-section", () => ({ LabsSection: () => null }));
vi.mock("../illness-section", () => ({ IllnessSection: () => null }));
vi.mock("../vorsorge-section", () => ({ VorsorgeSection: () => null }));

import {
  LAYOUT_GROUPS,
  LAYOUT_GROUP_IDS,
  isLayoutGroupId,
  layoutGroupModule,
} from "../layout-groups";
import { LAYOUT_GROUP_BODY_IDS } from "../layout-group-body";

describe("layout-groups registry", () => {
  it("exposes the seven Arrangement modules as statically-generated subpage params", () => {
    // v1.44 — mood left: its page was tag management, which lives under
    // Settings > Modules > Mood now (`/settings/layout/mood` redirects).
    expect(LAYOUT_GROUP_IDS).toEqual([
      "dashboard",
      "insights",
      "medications",
      "labs",
      "illness",
      "documents",
      "checkups",
    ]);
    // generateStaticParams() shape.
    expect(LAYOUT_GROUP_IDS.map((module) => ({ module }))).toEqual([
      { module: "dashboard" },
      { module: "insights" },
      { module: "medications" },
      { module: "labs" },
      { module: "illness" },
      { module: "documents" },
      { module: "checkups" },
    ]);
  });

  it("guards unknown segments", () => {
    expect(isLayoutGroupId("medications")).toBe(true);
    expect(isLayoutGroupId("checkups")).toBe(true);
    expect(isLayoutGroupId("nope")).toBe(false);
    expect(isLayoutGroupId("")).toBe(false);
  });

  it("gates the toggleable tracking modules and leaves the rest always-on", () => {
    const gate = (id: string) =>
      LAYOUT_GROUPS.some((group) => group.id === id)
        ? layoutGroupModule(id)
        : "not-a-group";
    expect(gate("medications")).toBe("medications");
    expect(gate("mood")).toBe("not-a-group");
    expect(gate("labs")).toBe("labs");
    expect(gate("illness")).toBe("illness");
    // dashboard / insights / checkups are never gated.
    expect(gate("dashboard")).toBeUndefined();
    expect(gate("insights")).toBeUndefined();
    expect(gate("checkups")).toBeUndefined();
  });

  it("has a section body for every id and the canonical i18n keys", () => {
    expect([...LAYOUT_GROUP_BODY_IDS].sort()).toEqual(
      LAYOUT_GROUPS.map((group) => group.id).sort(),
    );
    for (const group of LAYOUT_GROUPS) {
      expect(group.titleKey).toBe(`settings.sections.layout.${group.id}.title`);
      expect(group.descriptionKey).toBe(
        `settings.sections.layout.${group.id}.description`,
      );
    }
  });
});
