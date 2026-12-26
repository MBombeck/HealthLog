/**
 * What the contract tells an app about showing the questionnaires is held
 * against the instruments the server scores with, because an app builds its
 * answer buttons from it: the order the answers stand in, and which SCI item
 * uses which answer group.
 */
import { describe, expect, it } from "vitest";

import { INSTRUMENTS } from "@/lib/mental-health/instruments";
import { buildOpenApiDocument } from "@/lib/openapi/registry";

interface Schema {
  description?: string;
  required?: string[];
  properties?: Record<string, Schema>;
}

const doc = buildOpenApiDocument() as unknown as {
  components: { schemas: Record<string, Schema> };
  paths: Record<string, { get?: { description?: string } }>;
};
const wording = doc.components.schemas.QuestionnaireWording;

/** "items 1 to 4", "item 8", as the contract writes a run of items. */
function itemRun(groups: readonly string[], group: string): string {
  const first = groups.indexOf(group) + 1;
  const last = groups.lastIndexOf(group) + 1;
  return first === last ? `item ${first}` : `items ${first} to ${last}`;
}

describe("the questionnaire wording contract", () => {
  it("requires the attribution of every entry, shown as given", () => {
    expect(wording.required).toContain("attribution");
    expect(wording.properties?.attribution.description).toContain("unchanged");
  });

  it("names the SCI answer group and stem of every item", () => {
    const { optionGroups = [], stemIds } = INSTRUMENTS.SCI;
    for (const group of new Set(optionGroups)) {
      expect(wording.properties?.anchors.description).toContain(
        `\`${group}\` (${itemRun(optionGroups, group)})`,
      );
    }
    for (const stem of new Set(stemIds)) {
      expect(wording.properties?.stems.description).toContain(
        `\`${stem}\` (${itemRun(stemIds, stem)})`,
      );
    }
  });

  it("states the answer order the source forms use", () => {
    expect(INSTRUMENTS.WHO5.optionOrder).toEqual([5, 4, 3, 2, 1, 0]);
    expect(INSTRUMENTS.SCI.optionOrder).toEqual([4, 3, 2, 1, 0]);
    expect(INSTRUMENTS.PHQ9.optionOrder).toEqual([0, 1, 2, 3]);
    expect(INSTRUMENTS.GAD7.optionOrder).toEqual([0, 1, 2, 3]);
    const text = wording.properties?.anchors.description;
    expect(text).toContain("WHO5 and SCI from the highest score down");
    expect(text).toContain("never the position");
  });

  it("tells a client when the crisis card shows and which locale to send", () => {
    const text = doc.paths["/api/mental-health/wording"].get?.description;
    expect(INSTRUMENTS.PHQ9.safetyItemIndex).toBe(8);
    expect(text).toContain("`items[8]`");
    expect(text).toContain("whatever the total");
    expect(text).toContain("never this answer's `language`");
  });
});
