import { MOOD_DIMENSIONS, type MoodDimensionKey } from "@/lib/mood/dimensions";

/**
 * Which sections a mood entry shows, and in what order.
 *
 * Kept in the mood-tag layout blob (`User.moodTagLayoutJson`) beside the tag
 * groups and resolved on the server, so the web form and the apps read one
 * finished list and none of them owns a default. A key this build does not
 * know is dropped on read, a key the blob does not mention is appended and
 * shown: nobody who never opened the setting sees a change, and a section
 * added later is not lost for somebody who did.
 *
 * Display only. A hidden section takes nothing from a stored entry, and an
 * entry that holds something in one still shows it when it is edited
 * ({@link shownEntryParts}).
 */

/** The sections below the tags, in their default order. */
export const MOOD_ENTRY_SECTIONS = [
  "stateOfMind",
  "work",
  "contacts",
  "leisure",
  "events",
  "linkedDay",
  "details",
] as const;

export type MoodEntrySection = (typeof MOOD_ENTRY_SECTIONS)[number];

/** The state-of-mind sliders, always in the order of the scales themselves. */
const MOOD_ENTRY_SLIDERS: readonly MoodDimensionKey[] = MOOD_DIMENSIONS.map(
  (dimension) => dimension.key,
);

/** One row on the wire and in the blob. */
export interface EntryPart<K extends string = string> {
  key: K;
  visible: boolean;
}

export interface MoodEntryLayout {
  entrySections: EntryPart<MoodEntrySection>[];
  entrySliders: EntryPart<MoodDimensionKey>[];
}

/** The two stored lists over the defaults, every known key exactly once. */
export function resolveMoodEntryLayout(stored: {
  entrySections?: readonly EntryPart[];
  entrySliders?: readonly EntryPart[];
}): MoodEntryLayout {
  const sections = new Map<string, boolean>();
  for (const { key, visible } of stored.entrySections ?? []) {
    if (!sections.has(key)) sections.set(key, visible);
  }
  const known = new Set<string>(MOOD_ENTRY_SECTIONS);
  const order = new Set<MoodEntrySection>([
    ...([...sections.keys()].filter((key) =>
      known.has(key),
    ) as MoodEntrySection[]),
    ...MOOD_ENTRY_SECTIONS,
  ]);
  return {
    entrySections: [...order].map((key) => ({
      key,
      visible: sections.get(key) ?? true,
    })),
    entrySliders: MOOD_ENTRY_SLIDERS.map((key) => ({
      key,
      visible:
        stored.entrySliders?.find((slider) => slider.key === key)?.visible ??
        true,
    })),
  };
}

/** What an entry already holds, by section and by slider. */
export interface EntryHoldings {
  sections: ReadonlySet<MoodEntrySection>;
  sliders: ReadonlySet<MoodDimensionKey>;
}

export interface ShownEntryParts {
  sections: MoodEntrySection[];
  sliders: MoodDimensionKey[];
}

/**
 * The sections and sliders to draw, in order: the ones switched on, and the
 * ones the entry holds something in. State of mind with every slider switched
 * off is not drawn, since there would be nothing in it.
 */
export function shownEntryParts(
  layout: MoodEntryLayout,
  held: EntryHoldings,
): ShownEntryParts {
  const stateOfMindOn = layout.entrySections.some(
    (section) => section.key === "stateOfMind" && section.visible,
  );
  const sliders = layout.entrySliders
    .filter(
      (slider) =>
        (stateOfMindOn && slider.visible) || held.sliders.has(slider.key),
    )
    .map((slider) => slider.key);
  return {
    sections: layout.entrySections
      .filter(({ key, visible }) =>
        key === "stateOfMind"
          ? sliders.length > 0
          : visible || held.sections.has(key),
      )
      .map((section) => section.key),
    sliders,
  };
}
