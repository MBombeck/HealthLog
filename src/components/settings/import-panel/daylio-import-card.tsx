"use client";

import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Smile } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FilePicker } from "@/components/ui/file-picker";
import { Label } from "@/components/ui/label";
import { ListItem } from "@/components/ui/list-row";
import { NativeSelect } from "@/components/ui/native-select";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { apiFetch, ApiError } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { guessFormat, readHead, type FileHead } from "@/lib/import/csv-mapping";
import { DAYLIO_TAG_MAP_MAX_CHARS } from "@/lib/import/daylio-limits";
import { MAX_IMPORTED_CUSTOM_TAGS_PER_USER } from "@/lib/mood/custom-tag-limits";
import { MOOD_ENUM_BY_SCORE, MOOD_LABEL_KEYS } from "@/lib/mood/labels";
import {
  invalidateKeys,
  moodDependentKeys,
  queryKeys,
  refetchInactiveDailyReads,
} from "@/lib/query-keys";
import type { RecordImportResult } from "@/lib/validations/record-import";

import {
  CHOOSE_BUTTON_CLASS,
  SourceIcon,
  useOpenOnAnchor,
} from "./import-card-shell";
import {
  ActivityMapping,
  type DaylioActivity,
} from "./daylio-activity-mapping";
import { RecordImportOutcome } from "./record-import-outcome";

const HEAD_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const ANCHOR = "import-daylio-csv";

type DateOrder = "iso" | "dmy" | "mdy";
type MoodName = NonNullable<RecordImportResult["daylio"]>["moods"][number];

/**
 * Settings > Export & Import: a Daylio CSV export (#1694). The sheet is the
 * spreadsheet import's, with the column mapping replaced by the mood names:
 * the check lists every name in the file, a name the server does not know is
 * placed on the scale here, and the next check reads it so. Each activity
 * lists the tag it meets by name; any of them can be pointed at another tag.
 */
export function DaylioImportSource() {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const start = () => {
    setSession((n) => n + 1);
    setOpen(true);
  };
  useOpenOnAnchor(ANCHOR, start);
  return (
    <>
      <ListItem
        id="import-daylio-csv"
        className="scroll-mt-28"
        data-testid="import-card-daylio-csv"
        icon={<SourceIcon icon={Smile} />}
        title={t("recordImport.row.daylio")}
        meta={t("recordImport.daylio.rowMeta")}
        onSelect={start}
        trailing={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={CHOOSE_BUTTON_CLASS}
            data-slot="record-import-open-daylio"
            onClick={start}
          >
            {t("settings.sections.export.import.pickerChoose")}
          </Button>
        }
      />
      {open ? (
        <DaylioImportSheet
          key={session}
          onOpenChange={(next) => !next && setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** The map with `name` set to `value`, or without it when `value` is null. */
function withEntry<V>(
  map: Record<string, V>,
  name: string,
  value: V | null,
): Record<string, V> {
  const next = { ...map };
  if (value === null) delete next[name];
  else next[name] = value;
  return next;
}

function DaylioImportSheet({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [head, setHead] = useState<FileHead | null>(null);
  const [dateOrder, setDateOrder] = useState<DateOrder>("iso");
  const [names, setNames] = useState<MoodName[]>([]);
  const [assigned, setAssigned] = useState<Record<string, number>>({});
  const [activities, setActivities] = useState<DaylioActivity[]>([]);
  const [mapped, setMapped] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<RecordImportResult | null>(null);
  const [done, setDone] = useState<RecordImportResult | null>(null);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0] ?? null;
    e.target.value = "";
    setCheck(null);
    setDone(null);
    setError(null);
    setNames([]);
    setAssigned({});
    setActivities([]);
    setMapped({});
    if (!picked) return;
    if (picked.size > MAX_FILE_BYTES) {
      setError(t("recordImport.error.tooLarge"));
      return;
    }
    const parsedHead = readHead(await picked.slice(0, HEAD_BYTES).text());
    const dateColumn = (parsedHead.rows[0] ?? []).findIndex(
      (c) => c.trim().toLowerCase() === "full_date",
    );
    setFile(picked);
    setHead(parsedHead);
    setDateOrder(
      guessFormat(parsedHead, dateColumn < 0 ? undefined : dateColumn)
        .dateOrder,
    );
  }

  async function send(dryRun: boolean) {
    if (!file) return;
    setBusy(true);
    setError(null);
    const params = daylioParams({ dryRun, dateOrder, assigned, mapped });
    if (!params) {
      setError(t("recordImport.daylio.mapTooLong"));
      setBusy(false);
      return;
    }
    try {
      const result = await apiFetch<RecordImportResult>(
        `/api/import/daylio-csv?${params}`,
        {
          method: "POST",
          headers: { "Content-Type": "text/csv" },
          body: file,
          signal: AbortSignal.timeout(5 * 60_000),
        },
      );
      if (dryRun) {
        setCheck(result);
        setNames(result.daylio?.moods ?? []);
        setActivities(result.daylio?.activities ?? []);
      } else {
        setDone(result);
        void invalidateKeys(queryClient, [
          ...moodDependentKeys,
          queryKeys.moodTagCatalog(),
          queryKeys.customMetrics(),
        ]);
        void refetchInactiveDailyReads(queryClient);
      }
    } catch (err) {
      setError(importErrorText(err, t));
    } finally {
      setBusy(false);
    }
  }

  const over = tagsOver(check);
  const unassigned = names.filter(
    (m) => m.score === null && assigned[m.name] === undefined,
  );

  return (
    <ResponsiveSheet
      open
      onOpenChange={onOpenChange}
      title={t("recordImport.sheetTitle.daylio")}
      footer={
        done ? null : (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={!file || busy}
              data-slot="record-import-check"
              onClick={() => send(true)}
            >
              {t("recordImport.check")}
            </Button>
            <Button
              type="button"
              disabled={!check || busy || check.inserted === 0 || over > 0}
              data-slot="record-import-run"
              onClick={() => send(false)}
            >
              {check
                ? t("recordImport.run", { count: fmt.integer(check.inserted) })
                : t("recordImport.runIdle")}
            </Button>
          </>
        )
      }
    >
      <div
        className="space-y-4"
        data-slot="record-import-sheet"
        data-kind="daylio"
      >
        <Label htmlFor={fileId} className="sr-only">
          {t("recordImport.file")}
        </Label>
        <FilePicker
          id={fileId}
          accept=".csv,text/csv,text/plain"
          data-slot="record-import-file"
          onChange={onFile}
          fileName={file?.name ?? null}
        />
        {head ? (
          <>
            {names.length > 0 ? (
              <MoodMapping
                names={names}
                assigned={assigned}
                onAssign={(name, score) => {
                  setCheck(null);
                  setAssigned((a) => withEntry(a, name, score));
                }}
              />
            ) : null}
            <TagsOverLine over={over} />
            {activities.length > 0 ? (
              <ActivityMapping
                activities={activities}
                mapped={mapped}
                onMap={(name, key) => {
                  setCheck(null);
                  setMapped((m) => withEntry(m, name, key));
                }}
              />
            ) : null}
            <DateOrderField
              value={dateOrder}
              onChange={(v) => {
                setCheck(null);
                setDateOrder(v);
              }}
            />
            <FileHeadTable head={head} />
          </>
        ) : null}
        {unassigned.length > 0 ? (
          <p
            className="text-muted-foreground text-xs"
            data-slot="record-import-missing"
          >
            {t("recordImport.missing", {
              fields: unassigned.map((m) => m.name).join(", "),
            })}
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="text-destructive text-sm"
            data-slot="record-import-error"
          >
            {error}
          </p>
        ) : null}
        {(done ?? check) ? (
          <RecordImportOutcome result={(done ?? check)!} done={done !== null} />
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}

/** One select per mood name in the file: where it sits on the scale. */
function MoodMapping({
  names,
  assigned,
  onAssign,
}: {
  names: MoodName[];
  assigned: Record<string, number>;
  onAssign: (name: string, score: number | null) => void;
}) {
  const { t } = useTranslations();
  return (
    <fieldset
      className="grid gap-4 sm:grid-cols-2"
      data-slot="record-import-mapping"
    >
      <legend className="mb-2 text-sm font-medium">
        {t("recordImport.daylio.moods")}
      </legend>
      {names.map((m, i) => {
        const value = assigned[m.name] ?? m.score;
        return (
          <div key={m.name} className="grid gap-1.5">
            <Label htmlFor={`daylio-mood-${i}`}>{m.name}</Label>
            <NativeSelect
              id={`daylio-mood-${i}`}
              data-slot="record-import-map-mood"
              value={value === null ? "" : String(value)}
              onChange={(e) =>
                onAssign(
                  m.name,
                  e.target.value === "" ? null : Number(e.target.value),
                )
              }
            >
              <option value="">{t("recordImport.daylio.unassigned")}</option>
              {[5, 4, 3, 2, 1].map((score) => (
                <option key={score} value={String(score)}>
                  {t(MOOD_LABEL_KEYS[MOOD_ENUM_BY_SCORE[score]])}
                </option>
              ))}
            </NativeSelect>
          </div>
        );
      })}
    </fieldset>
  );
}

/**
 * The request's query: the date order, the placed moods and the changed rows
 * of the activity mapping; null when those rows are too long to ride in the
 * request's address.
 */
function daylioParams(q: {
  dryRun: boolean;
  dateOrder: DateOrder;
  assigned: Record<string, number>;
  mapped: Record<string, string>;
}): URLSearchParams | null {
  const params = new URLSearchParams({
    dryRun: q.dryRun ? "1" : "0",
    dateOrder: q.dateOrder,
  });
  if (Object.keys(q.assigned).length > 0) {
    params.set("moods", JSON.stringify(q.assigned));
  }
  if (Object.keys(q.mapped).length > 0) {
    const map = JSON.stringify(q.mapped);
    if (encodeURIComponent(map).length > DAYLIO_TAG_MAP_MAX_CHARS) return null;
    params.set("tags", map);
  }
  return params;
}

/** New tags past the import ceiling, after the mapping the check read. */
function tagsOver(check: RecordImportResult | null): number {
  const ceiling = check?.daylio?.tagCeiling;
  return ceiling ? Math.max(0, ceiling.fresh - ceiling.room) : 0;
}

/** How many new tags a checked file has past the import ceiling. */
function TagsOverLine({ over }: { over: number }) {
  const { t } = useTranslations();
  if (over === 0) return null;
  return (
    <p
      className="text-muted-foreground text-xs"
      data-slot="record-import-tags-over"
    >
      {t("recordImport.daylio.tagsOver", {
        over,
        max: MAX_IMPORTED_CUSTOM_TAGS_PER_USER,
      })}
    </p>
  );
}

function DateOrderField({
  value,
  onChange,
}: {
  value: DateOrder;
  onChange: (v: DateOrder) => void;
}) {
  const { t } = useTranslations();
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div className="grid gap-1.5">
        <Label htmlFor="daylio-import-dates">
          {t("recordImport.dateOrder")}
        </Label>
        <NativeSelect
          id="daylio-import-dates"
          value={value}
          onChange={(e) => onChange(e.target.value as DateOrder)}
        >
          {(["iso", "dmy", "mdy"] as const).map((o) => (
            <option key={o} value={o}>
              {t(`recordImport.dateOrderOption.${o}`)}
            </option>
          ))}
        </NativeSelect>
      </div>
    </div>
  );
}

function FileHeadTable({ head }: { head: FileHead }) {
  return (
    <div
      className="max-h-48 overflow-auto overscroll-contain rounded-lg border"
      data-slot="record-import-head"
    >
      <table className="w-full text-xs">
        <tbody className="divide-border divide-y">
          {head.rows.map((row, r) => (
            <tr
              key={r}
              className={r === 0 ? "bg-muted font-medium" : undefined}
            >
              {row.map((c, i) => (
                <td key={i} className="max-w-40 truncate p-2 whitespace-nowrap">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The sheet's line for a refused or failed check or import. */
function importErrorText(
  err: unknown,
  t: ReturnType<typeof useTranslations>["t"],
): string {
  const status = err instanceof ApiError ? err.status : 0;
  if (status === 429) return t("recordImport.error.rateLimited");
  if (status === 413) return t("recordImport.error.tooLarge");
  if (status === 414) return t("recordImport.daylio.mapTooLong");
  if (
    err instanceof ApiError &&
    err.meta?.errorCode === "import.daylio.too_many_tags"
  ) {
    return t("recordImport.daylio.tooManyTags", {
      max: MAX_IMPORTED_CUSTOM_TAGS_PER_USER,
    });
  }
  return status === 422
    ? t("recordImport.error.invalid")
    : t("recordImport.error.failed");
}
