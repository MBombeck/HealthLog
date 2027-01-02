"use client";

import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useTranslations } from "@/lib/i18n/context";
import { catalogTagLabelKey, isCustomTagKey } from "@/lib/mood/tag-label-key";

import type { MoodEntry } from "./mood-list-rows";
import { tagDisplayName, useMoodTagManage } from "./manage/use-mood-tag-manage";

/**
 * The tags of one entry as the list prints them: the chosen tags, the rated
 * factors by name, then the free-text ones.
 *
 * A built-in tag names itself. The person's own ones are named by the
 * management read, which knows the archived ones too; it is one shared read for
 * the whole page, and none while no entry on it carries such a tag. It is the
 * person's own and refused inside a shared record, so it is not asked there.
 *
 * `none` is true only for an entry without any tag, never for one whose names
 * are still on their way.
 */
export function useEntryTagNames(
  entry: Pick<MoodEntry, "tags" | "tagKeys" | "ratedFactors">,
): { names: string; none: boolean } {
  const { t } = useTranslations();
  const { inSharedRecord } = useRecordCapabilities();
  const keys = [
    ...(entry.tagKeys ?? []),
    ...(entry.ratedFactors ?? []).map((factor) => factor.key),
  ];
  const { data } = useMoodTagManage(
    !inSharedRecord && keys.some(isCustomTagKey),
  );
  const own = data?.categories?.flatMap((category) => category.tags) ?? [];
  const chosen = keys.flatMap((key) => {
    if (!isCustomTagKey(key)) return [t(catalogTagLabelKey(key))];
    const tag = own.find((candidate) => candidate.key === key);
    return tag ? [tagDisplayName(tag, t)] : [];
  });
  return {
    names: [...chosen, ...entry.tags].join(", "),
    none: keys.length === 0 && entry.tags.length === 0,
  };
}
