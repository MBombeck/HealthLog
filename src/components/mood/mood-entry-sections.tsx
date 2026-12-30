"use client";

/**
 * The sections below the tags of a mood entry, for both surfaces: the capture
 * sheet and the list's edit dialog.
 *
 * Which ones are drawn, and in what order, is the person's choice
 * (`/settings/mood`), resolved on the server and read with the tag catalogue both surfaces
 * load anyway. A section that is switched off still shows for an entry that
 * holds something in it, so an answer can always be seen and corrected.
 */
import { Fragment, useMemo, type ComponentProps, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { apiGet } from "@/lib/api/api-fetch";
import type { MoodDimensionKey } from "@/lib/mood/dimensions";
import {
  resolveMoodEntryLayout,
  shownEntryParts,
  type EntryHoldings,
  type MoodEntryLayout,
  type MoodEntrySection,
  type ShownEntryParts,
} from "@/lib/mood/entry-layout";
import type { LinkedDayContext } from "@/lib/mood/linked-context";
import { queryKeys } from "@/lib/query-keys";
import { getA1ForMood } from "@/lib/validations/mood";
import {
  MoodContextSection,
  MoodLinkedDaySection,
  contextSectionCount,
  type MoodContextState,
} from "./mood-context-fields";
import { MoodLevelASection, type LevelAState } from "./mood-level-a-fields";

const CONTEXT_SECTIONS = ["work", "contacts", "leisure", "events"] as const;

const NOTHING_SHOWN: ShownEntryParts = { sections: [], sliders: [] };

/**
 * What an entry holds. Pleasantness counts only when it says something else
 * than the face: every entry carries the value the face implies.
 */
export function moodEntryHoldings(entry: {
  mood: string;
  levelA: LevelAState;
  context: MoodContextState;
  details: boolean;
}): EntryHoldings {
  const sections = new Set<MoodEntrySection>(
    CONTEXT_SECTIONS.filter((key) => contextSectionCount(entry.context, key)),
  );
  if (entry.details) sections.add("details");
  const implied = entry.mood ? getA1ForMood(entry.mood) : null;
  const sliders = new Set<MoodDimensionKey>(
    (Object.keys(entry.levelA) as MoodDimensionKey[]).filter(
      (key) =>
        entry.levelA[key] !== null &&
        !(key === "a1" && entry.levelA.a1 === implied),
    ),
  );
  return { sections, sliders };
}

/**
 * The parts to draw for an entry. Nothing while the choice is still loading,
 * so a hidden section never flashes up; everything when it cannot be read.
 * `enabled` is off while no entry is open, so a list costs no read.
 */
export function useShownEntryParts(
  held: EntryHoldings,
  enabled = true,
): ShownEntryParts {
  const { isAuthenticated } = useAuth();
  const { data, isLoading } = useQuery({
    queryKey: queryKeys.moodTagCatalog(),
    queryFn: async () => apiGet<Partial<MoodEntryLayout>>("/api/mood/tags"),
    enabled: enabled && isAuthenticated,
    staleTime: 60 * 60 * 1000,
  });
  const layout = useMemo(() => resolveMoodEntryLayout(data ?? {}), [data]);
  return isLoading ? NOTHING_SHOWN : shownEntryParts(layout, held);
}

export function MoodEntrySections({
  shown,
  levelA,
  timeZone,
  context,
  onContextChange,
  linked,
  details,
}: {
  shown: ShownEntryParts;
  levelA: Omit<ComponentProps<typeof MoodLevelASection>, "sliders">;
  timeZone: string;
  context: MoodContextState;
  onContextChange: (next: MoodContextState) => void;
  /** What the other modules hold for the entry's day, read-only. */
  linked: LinkedDayContext | null;
  /** The note, in the shape of the surface it stands on. */
  details: ReactNode;
}) {
  function section(key: MoodEntrySection): ReactNode {
    switch (key) {
      case "stateOfMind":
        return <MoodLevelASection {...levelA} sliders={shown.sliders} />;
      case "linkedDay":
        return <MoodLinkedDaySection linked={linked} />;
      case "details":
        return details;
      default:
        return (
          <MoodContextSection
            section={key}
            timeZone={timeZone}
            value={context}
            onChange={onContextChange}
          />
        );
    }
  }
  return shown.sections.map((key) => (
    <Fragment key={key}>{section(key)}</Fragment>
  ));
}
