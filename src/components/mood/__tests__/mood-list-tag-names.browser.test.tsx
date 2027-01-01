/**
 * The mood list names the tags an entry carries: chosen ones, rated factors,
 * then free text, in the table row and in the card alike.
 */
import { beforeEach, expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import {
  MoodCardRow,
  MoodTableRow,
  type MoodEntry,
} from "@/components/mood/mood-list-rows";

const ENTRY: MoodEntry = {
  id: "e",
  date: "2026-10-01",
  mood: "GUT",
  score: 4,
  tags: [],
  tagKeys: ["worked_out", "custom:archived"],
  ratedFactors: [],
  a1: null,
  a2: null,
  a3: null,
  a4: null,
  a5: null,
  note: null,
  context: null,
  source: "MANUAL",
  tz: "UTC",
  moodLoggedAt: "2026-10-01T08:00:00.000Z",
};

const ROW = {
  isSelected: false,
  canManage: true,
  noteExpanded: false,
  onToggleNote: () => {},
  onToggleRow: () => {},
  onEdit: () => {},
  onDelete: () => {},
};

const table = (...entries: MoodEntry[]) => (
  <table>
    <tbody>
      {entries.map((entry) => (
        <MoodTableRow key={entry.id} entry={entry} {...ROW} />
      ))}
    </tbody>
  </table>
);

let api: ReturnType<typeof stubFetch>;
beforeEach(() => {
  api = stubFetch().on("GET", "/api/mood/tags", {
    data: {
      categories: [
        {
          key: "custom",
          labelKey: "mood.tagCategory.custom",
          icon: null,
          tags: [
            {
              key: "custom:archived",
              labelKey: null,
              label: "Choir",
              icon: null,
              kind: "BINARY",
              custom: true,
              archived: true,
            },
          ],
        },
      ],
    },
  });
});

it("names chosen tags in the table row, an archived one too, with one read for the page", async () => {
  const { screen } = await renderWithApp(
    table(ENTRY, { ...ENTRY, id: "f" }, { ...ENTRY, id: "g", tagKeys: [] }),
  );
  await expect
    .poll(() => screen.getByText("worked out, Choir", { exact: true }).length)
    .toBe(2);
  await expect.element(screen.getByText("-", { exact: true })).toBeVisible();
  expect(api.calls("GET", "/api/mood/tags")).toHaveLength(1);
});

it("names chosen tags in the card", async () => {
  const { screen } = await renderWithApp(
    <MoodCardRow entry={ENTRY} {...ROW} />,
  );
  await expect
    .element(screen.getByText("worked out, Choir", { exact: true }))
    .toBeInTheDocument();
});

it("puts rated factors by name before the free text, and reads nothing for built-in tags", async () => {
  await renderWithApp(
    table({
      ...ENTRY,
      tagKeys: ["walked"],
      ratedFactors: [{ key: "factor_stress", rating: 4 }],
      tags: ["garden"],
    }),
  );
  await expect
    .poll(() => document.body.textContent)
    .toContain("walked, stress, garden");
  expect(api.calls("GET", "/api/mood/tags")).toHaveLength(0);
});
