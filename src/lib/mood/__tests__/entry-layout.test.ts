import { describe, expect, it } from "vitest";

import {
  MOOD_ENTRY_SECTIONS,
  resolveMoodEntryLayout,
  shownEntryParts,
  type EntryHoldings,
} from "@/lib/mood/entry-layout";
import {
  mergeMoodTagLayout,
  moodTagLayoutSchema,
  parseStoredMoodTagLayout,
  stripGroupFromLayout,
} from "@/lib/mood/tag-layout";

const NOTHING: EntryHoldings = { sections: new Set(), sliders: new Set() };

function hide(...keys: string[]) {
  return keys.map((key) => ({ key, visible: false }));
}

describe("resolveMoodEntryLayout", () => {
  it("shows every section and slider in the default order when nothing is stored", () => {
    const layout = resolveMoodEntryLayout({});
    expect(layout.entrySections).toEqual(
      MOOD_ENTRY_SECTIONS.map((key) => ({ key, visible: true })),
    );
    expect(layout.entrySliders).toEqual(
      ["a1", "a2", "a3", "a4", "a5"].map((key) => ({ key, visible: true })),
    );
  });

  it("puts the stored order first, drops unknown keys and repeats, appends the rest shown", () => {
    const { entrySections } = resolveMoodEntryLayout({
      entrySections: [
        { key: "details", visible: true },
        { key: "ghost", visible: true },
        { key: "work", visible: false },
        { key: "work", visible: true },
      ],
    });
    expect(entrySections).toEqual([
      { key: "details", visible: true },
      { key: "work", visible: false },
      { key: "stateOfMind", visible: true },
      { key: "contacts", visible: true },
      { key: "leisure", visible: true },
      { key: "events", visible: true },
      { key: "linkedDay", visible: true },
    ]);
  });

  it("keeps the sliders in the order of the scales", () => {
    const { entrySliders } = resolveMoodEntryLayout({
      entrySliders: hide("a4", "a2"),
    });
    expect(entrySliders.map((s) => s.key)).toEqual([
      "a1",
      "a2",
      "a3",
      "a4",
      "a5",
    ]);
    expect(entrySliders.filter((s) => !s.visible).map((s) => s.key)).toEqual([
      "a2",
      "a4",
    ]);
  });
});

describe("shownEntryParts", () => {
  it("leaves a hidden section out of a new entry", () => {
    const layout = resolveMoodEntryLayout({
      entrySections: hide("work", "linkedDay"),
    });
    const { sections } = shownEntryParts(layout, NOTHING);
    expect(sections).not.toContain("work");
    expect(sections).not.toContain("linkedDay");
    expect(sections).toContain("contacts");
  });

  it("shows a hidden section the entry holds something in", () => {
    const layout = resolveMoodEntryLayout({
      entrySections: hide("work", "leisure"),
    });
    const { sections } = shownEntryParts(layout, {
      sections: new Set(["work"]),
      sliders: new Set(),
    });
    expect(sections).toContain("work");
    expect(sections).not.toContain("leisure");
  });

  it("shows only the answered sliders of a hidden state of mind", () => {
    const layout = resolveMoodEntryLayout({
      entrySections: hide("stateOfMind"),
    });
    expect(shownEntryParts(layout, NOTHING).sections).not.toContain(
      "stateOfMind",
    );
    const held = shownEntryParts(layout, {
      sections: new Set(),
      sliders: new Set(["a2"]),
    });
    expect(held.sections).toContain("stateOfMind");
    expect(held.sliders).toEqual(["a2"]);
  });

  it("drops state of mind when every slider is switched off", () => {
    const layout = resolveMoodEntryLayout({
      entrySliders: hide("a1", "a2", "a3", "a4", "a5"),
    });
    expect(shownEntryParts(layout, NOTHING).sections).not.toContain(
      "stateOfMind",
    );
  });
});

describe("the mood-tag layout blob carries the entry sections", () => {
  const stored = {
    groupOrder: ["feelings", "customcat:x"],
    entrySections: hide("work"),
    entrySliders: hide("a3"),
  };

  it("parses them, and an older client's order-only write keeps them", () => {
    expect(parseStoredMoodTagLayout(stored)).toEqual(stored);
    expect(mergeMoodTagLayout(stored, { groupOrder: ["custom"] })).toEqual({
      ...stored,
      groupOrder: ["custom"],
    });
    expect(
      mergeMoodTagLayout(stored, { entrySections: hide("events") }),
    ).toEqual({ ...stored, entrySections: hide("events") });
  });

  it("keeps them when a tag group is deleted", () => {
    expect(stripGroupFromLayout(stored, "customcat:x")).toEqual({
      ...stored,
      groupOrder: ["feelings"],
    });
  });

  it("refuses a row without a visibility", () => {
    expect(
      moodTagLayoutSchema.safeParse({ entrySections: [{ key: "work" }] })
        .success,
    ).toBe(false);
  });
});
