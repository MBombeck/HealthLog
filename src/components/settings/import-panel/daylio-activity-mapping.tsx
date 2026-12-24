"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NATIVE_SELECT_CLASS } from "@/components/ui/native-select";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { apiGet } from "@/lib/api/api-fetch";
import { foldLabel } from "@/lib/i18n/fold-label";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import type { RecordImportResult } from "@/lib/validations/record-import";

export type DaylioActivity = NonNullable<
  RecordImportResult["daylio"]
>["activities"][number];

/** The part of `GET /api/mood/tags` the mapping reads. */
interface TagCatalog {
  categories: Array<{
    tags: Array<{
      key: string;
      labelKey: string | null;
      label?: string | null;
      kind: "BINARY" | "RATED";
    }>;
  }>;
}

interface TagChoice {
  key: string;
  label: string;
  folded: string;
}

/** Matches one open row shows at most; the search narrows past them. */
export const TAG_CHOICES_SHOWN = 8;

/**
 * The tags a row offers for `search`: the first matches in catalogue order,
 * at most `TAG_CHOICES_SHOWN`. A long catalogue (an import brings hundreds of
 * tags) is never rendered whole.
 */
export function tagChoicesFor(
  choices: readonly TagChoice[],
  search: string,
): TagChoice[] {
  const needle = foldLabel(search);
  const out: TagChoice[] = [];
  for (const c of choices) {
    if (needle !== "" && !c.folded.includes(needle)) continue;
    out.push(c);
    if (out.length === TAG_CHOICES_SHOWN) break;
  }
  return out;
}

/**
 * One row per activity in the file: the tag it lands on. Prefilled with the
 * tag the server matched by name, else "create new"; a matched activity
 * offers no new tag, so it never becomes a second tag of one name. A row
 * opens to the tag picker's search and lists a few matches, so the sheet
 * holds one search and a handful of buttons however many tags there are.
 */
export function ActivityMapping({
  activities,
  mapped,
  onMap,
}: {
  activities: DaylioActivity[];
  mapped: Record<string, string>;
  onMap: (name: string, key: string | null) => void;
}) {
  const { t } = useTranslations();
  const [open, setOpen] = useState<string | null>(null);
  const { data, error, isError, refetch } = useQuery({
    queryKey: queryKeys.moodTagCatalog(),
    queryFn: async () => apiGet<TagCatalog>("/api/mood/tags"),
    staleTime: 60 * 60 * 1000,
  });
  const choices = useMemo(
    () =>
      (data?.categories ?? []).flatMap((c) =>
        c.tags
          .filter((tag) => tag.kind === "BINARY")
          .map((tag) => {
            const label = tag.label ?? t(tag.labelKey ?? "");
            return { key: tag.key, label, folded: foldLabel(label) };
          }),
      ),
    [data, t],
  );
  const labelOf = useMemo(
    () => new Map(choices.map((c) => [c.key, c.label])),
    [choices],
  );
  return (
    <fieldset
      className="grid gap-4 sm:grid-cols-2"
      data-slot="record-import-tag-mapping"
    >
      <legend className="mb-2 text-sm font-medium">
        {t("recordImport.daylio.activities")}
      </legend>
      {isError && !data ? (
        <QueryErrorRow
          inset
          error={error}
          message={t("mood.tagCatalogLoadError")}
          onRetry={() => void refetch()}
          className="sm:col-span-2"
        />
      ) : null}
      {activities.map((a, i) => {
        const value = mapped[a.name] ?? a.tag;
        return (
          <ActivityRow
            key={a.name}
            id={`daylio-activity-${i}`}
            activity={a}
            // Matched to a tag the picker hides: it keeps its own name.
            current={
              value === null
                ? t("recordImport.daylio.newTag")
                : (labelOf.get(value) ?? a.name)
            }
            open={open === a.name}
            choices={open === a.name ? choices : null}
            onOpen={setOpen}
            onPick={(key) => {
              setOpen(null);
              onMap(a.name, key === a.tag ? null : key);
            }}
          />
        );
      })}
    </fieldset>
  );
}

function ActivityRow({
  id,
  activity,
  current,
  open,
  choices,
  onOpen,
  onPick,
}: {
  id: string;
  activity: DaylioActivity;
  current: string;
  open: boolean;
  /** The catalogue, handed only to the open row. */
  choices: readonly TagChoice[] | null;
  onOpen: (name: string | null) => void;
  /** A tag key, or null for a new tag. */
  onPick: (key: string | null) => void;
}) {
  const { t } = useTranslations();
  const [search, setSearch] = useState("");
  const shown = open && choices ? tagChoicesFor(choices, search) : [];
  const option =
    "hover:bg-accent focus-visible:bg-accent w-full rounded-md px-3 py-2 text-start text-sm";
  return (
    <div className="grid gap-1.5" data-slot="record-import-map-tag-row">
      <Label htmlFor={id}>{activity.name}</Label>
      {open ? (
        <>
          <Input
            id={id}
            type="search"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                onOpen(null);
              }
            }}
            placeholder={current}
            aria-label={t("mood.tagSearch")}
            data-slot="record-import-map-tag-search"
          />
          <div
            className="grid gap-0.5 rounded-md border p-1"
            data-slot="record-import-map-tag-choices"
          >
            {activity.tag === null ? (
              <button
                type="button"
                className={option}
                onClick={() => onPick(null)}
              >
                {t("recordImport.daylio.newTag")}
              </button>
            ) : null}
            {shown.map((c) => (
              <button
                key={c.key}
                type="button"
                className={option}
                data-tag={c.key}
                onClick={() => onPick(c.key)}
              >
                {c.label}
              </button>
            ))}
          </div>
        </>
      ) : (
        <button
          id={id}
          type="button"
          className={`${NATIVE_SELECT_CLASS} items-center text-start`}
          data-slot="record-import-map-tag"
          onClick={() => {
            setSearch("");
            onOpen(activity.name);
          }}
        >
          <span className="truncate">{current}</span>
        </button>
      )}
    </div>
  );
}
