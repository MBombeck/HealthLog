import { describe, expect, it } from "vitest";

import {
  MODULE_LIST_CATEGORY_ORDER_MAX,
  MODULE_LIST_ORDER_MAX,
  normaliseModuleListOrder,
  resolveModuleListLayout,
  storedModuleListLayout,
  mergeCategoryOrder,
} from "../module-list-layout";

describe("resolveModuleListLayout", () => {
  it("answers the defaults, nothing saved, for an empty column", () => {
    const layout = resolveModuleListLayout(null);
    expect(layout.lists.labs).toEqual({
      view: "list",
      order: [],
      sortDir: "recentDesc",
      groupBy: "none",
      groupsOpen: "expanded",
      categoryOrder: [],
      summary: true,
      summaryMeasure: "steps",
      recommendationCountry: null,
      hiddenRecommendations: [],
      saved: false,
    });
    expect(layout.lists.illness.view).toBe("cards");
    expect(layout.lists.vorsorge.view).toBe("cards");
    expect(layout.lists.illness.saved).toBe(false);
  });

  it("fills a partial list field by field and marks it saved", () => {
    const layout = resolveModuleListLayout({
      version: 1,
      illness: { order: ["b", "a"] },
    });
    expect(layout.lists.illness).toEqual({
      view: "cards",
      order: ["b", "a"],
      sortDir: "recentDesc",
      groupBy: "none",
      groupsOpen: "expanded",
      categoryOrder: [],
      summary: true,
      summaryMeasure: "steps",
      recommendationCountry: null,
      hiddenRecommendations: [],
      saved: true,
    });
    expect(layout.lists.labs.saved).toBe(false);
  });

  it("drops malformed values instead of failing", () => {
    const layout = resolveModuleListLayout({
      labs: { view: "grid", sortDir: 3, order: "x" },
      vorsorge: "nonsense",
    });
    expect(layout.lists.labs).toEqual({
      view: "list",
      order: [],
      sortDir: "recentDesc",
      groupBy: "none",
      groupsOpen: "expanded",
      categoryOrder: [],
      summary: true,
      summaryMeasure: "steps",
      recommendationCountry: null,
      hiddenRecommendations: [],
      saved: false,
    });
    expect(layout.lists.vorsorge.saved).toBe(false);
  });
});

describe("summary choices", () => {
  it("keeps the workouts summary and its measure, drops malformed ones", () => {
    const layout = resolveModuleListLayout({
      workouts: { summary: false, summaryMeasure: "load" },
      labs: { summary: "no", summaryMeasure: "calories" },
    });
    expect(layout.lists.workouts).toMatchObject({
      summary: false,
      summaryMeasure: "load",
      recommendationCountry: null,
      hiddenRecommendations: [],
      saved: true,
    });
    expect(layout.lists.labs).toMatchObject({
      summary: true,
      summaryMeasure: "steps",
      recommendationCountry: null,
      hiddenRecommendations: [],
      saved: false,
    });
  });
});

describe("category choices", () => {
  it("keeps valid category choices and drops unknown ones", () => {
    const layout = resolveModuleListLayout({
      labs: { groupBy: "category", groupsOpen: "flagged" },
      illness: { groupBy: "panel", groupsOpen: "all" },
    });
    expect(layout.lists.labs).toMatchObject({
      groupBy: "category",
      groupsOpen: "flagged",
      saved: true,
    });
    expect(layout.lists.illness).toMatchObject({
      groupBy: "none",
      groupsOpen: "expanded",
      categoryOrder: [],
      summary: true,
      summaryMeasure: "steps",
      recommendationCountry: null,
      hiddenRecommendations: [],
      saved: false,
    });
  });
});

describe("category order", () => {
  it("keeps a stored category order, deduplicated, and marks the list saved", () => {
    const layout = resolveModuleListLayout({
      labs: { categoryOrder: ["thyroid", "lipids", "thyroid", 7, "other"] },
    });
    expect(layout.lists.labs).toMatchObject({
      categoryOrder: ["thyroid", "lipids", "other"],
      saved: true,
    });
  });

  it("drops a malformed category order and leaves the default", () => {
    const layout = resolveModuleListLayout({
      labs: { categoryOrder: "lipids" },
    });
    expect(layout.lists.labs.categoryOrder).toEqual([]);
    expect(layout.lists.labs.saved).toBe(false);
  });

  it("caps the category order on its own limit", () => {
    const keys = Array.from(
      { length: MODULE_LIST_CATEGORY_ORDER_MAX + 5 },
      (_, i) => `custom:${i}`,
    );
    const layout = resolveModuleListLayout({ labs: { categoryOrder: keys } });
    expect(layout.lists.labs.categoryOrder).toHaveLength(
      MODULE_LIST_CATEGORY_ORDER_MAX,
    );
  });

  it("hands every list its own copy of the default", () => {
    const layout = resolveModuleListLayout(null);
    layout.lists.labs.categoryOrder.push("lipids");
    expect(resolveModuleListLayout(null).lists.labs.categoryOrder).toEqual([]);
  });
});

describe("normaliseModuleListOrder", () => {
  it("keeps strings, drops duplicates, empties and over-long ids", () => {
    expect(
      normaliseModuleListOrder(["a", "a", "", 4, "b", "x".repeat(65)]),
    ).toEqual(["a", "b"]);
  });

  it("caps the length", () => {
    const ids = Array.from({ length: MODULE_LIST_ORDER_MAX + 10 }, (_, i) =>
      String(i),
    );
    expect(normaliseModuleListOrder(ids)).toHaveLength(MODULE_LIST_ORDER_MAX);
  });

  it("answers null for a non-array", () => {
    expect(normaliseModuleListOrder("a")).toBeNull();
  });
});

describe("storedModuleListLayout", () => {
  it("lists only the lists that carry a choice", () => {
    expect(
      storedModuleListLayout({ labs: { sortDir: "manual" }, illness: {} }),
    ).toEqual({ labs: { sortDir: "manual" } });
  });
});

describe("mergeCategoryOrder", () => {
  it("keeps the place of a saved category that is not on screen", () => {
    expect(
      mergeCategoryOrder(["lipids", "liver"], ["liver", "thyroid", "lipids"]),
    ).toEqual(["lipids", "liver", "thyroid"]);
  });

  it("is the shown order when nothing else was saved", () => {
    expect(mergeCategoryOrder(["b", "a"], [])).toEqual(["b", "a"]);
  });
});

describe("recommended check-ups", () => {
  it("keeps the country and the put-away ids, and drops malformed ones", () => {
    const { lists } = resolveModuleListLayout({
      vorsorge: {
        recommendationCountry: "off",
        hiddenRecommendations: ["dental", "dental", 7],
      },
      labs: { recommendationCountry: "FR", hiddenRecommendations: "dental" },
    });
    expect(lists.vorsorge).toMatchObject({
      recommendationCountry: "off",
      hiddenRecommendations: ["dental"],
      saved: true,
    });
    expect(lists.labs).toMatchObject({
      recommendationCountry: null,
      hiddenRecommendations: [],
      saved: false,
    });
  });
});
