"use client";

/**
 * Per integration, what the person keeps out of the sync (#1814): a metric
 * switched off, or date ranges of a metric to ignore. One link row in the
 * integration's sheet opens a sheet of its own: the metrics the source has
 * stored, each opening its switch and its ignored ranges.
 *
 * The rules are the server's (`/api/integrations/sync-exclusions`); this
 * renders them as they come and writes one rule at a time.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  Trash2,
} from "lucide-react";

import { MEASUREMENT_TYPE_LABEL_KEYS } from "@/components/measurements/measurement-list-meta";
import { dayBoundaryIso } from "@/components/measurements/list/list-model";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { InlineAction } from "@/components/ui/inline-action";
import { Label } from "@/components/ui/label";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { SettingRow } from "@/components/ui/setting-row";
import { Skeleton } from "@/components/ui/skeleton";
import { SwitchRow } from "@/components/ui/switch-row";
import { apiDelete, apiGet, apiPost } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type { OverviewKey } from "@/lib/integrations/overview";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import {
  invalidateKeys,
  measurementDependentKeys,
  queryKeys,
  refetchInactiveDailyReads,
} from "@/lib/query-keys";

import { DOCS_GUIDES_BASE } from "./setup-guide-link";

/** The integrations whose readings the rules apply to, by their source. */
export const SYNC_EXCLUSION_SOURCE_BY_KEY: Partial<
  Record<OverviewKey, string>
> = {
  "apple-health": "APPLE_HEALTH",
  "health-connect-app": "HEALTH_CONNECT",
  "health-connect-remote": "HEALTH_CONNECT",
  withings: "WITHINGS",
  whoop: "WHOOP",
  "google-health": "GOOGLE_HEALTH",
  garmin: "GARMIN",
  oura: "OURA",
  polar: "POLAR",
  nightscout: "NIGHTSCOUT",
};

export const SYNC_EXCLUSIONS_DOCS_HREF = `${DOCS_GUIDES_BASE}/data-cleanup/`;

interface Rule {
  id: string;
  type: string;
  from: string | null;
  to: string | null;
}

interface ExclusionList {
  source: string;
  types: string[];
  rules: Rule[];
}

function useExclusions(source: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.integrationsSyncExclusions(source),
    queryFn: () =>
      apiGet<ExclusionList>(
        `/api/integrations/sync-exclusions?source=${encodeURIComponent(source)}`,
      ),
    enabled,
  });
}

function useTypeLabel() {
  const { t } = useTranslations();
  return (type: string) =>
    MEASUREMENT_TYPE_LABEL_KEYS[type]
      ? t(MEASUREMENT_TYPE_LABEL_KEYS[type])
      : type;
}

/**
 * The row in the integration's sheet: what is kept out, at a glance. It opens
 * {@link SyncExclusionsPanel} in the same sheet, never a sheet of its own.
 */
export function SyncExclusionsRow({
  source,
  onOpen,
}: {
  source: string;
  onOpen: () => void;
}) {
  const { t } = useTranslations();
  const list = useExclusions(source, true);
  const off = (list.data?.rules ?? []).filter((r) => !r.from).length;
  const ranges = (list.data?.rules ?? []).filter((r) => r.from).length;
  const meta = [
    off > 0
      ? t("settings.syncExclusions.offCount", { count: String(off) })
      : null,
    ranges > 0
      ? t("settings.syncExclusions.rangeCount", { count: String(ranges) })
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  if (list.isSuccess && list.data.types.length === 0) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      data-slot="sync-exclusions-row"
      className="hover:bg-muted/40 focus-visible:ring-ring/50 -mt-4 flex min-h-14 w-full items-center gap-3 border-b py-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {t("settings.syncExclusions.title")}
        </span>
        <span className="text-muted-foreground block truncate text-xs">
          {meta || t("settings.syncExclusions.allSynced")}
        </span>
      </span>
      <ChevronRight
        className="text-muted-foreground size-4 shrink-0"
        aria-hidden="true"
      />
    </button>
  );
}

/**
 * The metrics and their rules as a page of the integration's sheet: a back
 * arrow returns to the integration, a metric drills in one level further.
 */
export function SyncExclusionsPanel({
  source,
  onBack,
}: {
  source: string;
  onBack: () => void;
}) {
  return <SyncExclusionsBody source={source} onBack={onBack} />;
}

function BackButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-ms-2 self-start"
      onClick={onClick}
      data-slot="sync-exclusions-back"
    >
      <ChevronLeft className="size-4" aria-hidden="true" />
      {label}
    </Button>
  );
}

function SyncExclusionsBody({
  source,
  onBack,
}: {
  source: string;
  onBack: () => void;
}) {
  const { t } = useTranslations();
  const typeLabel = useTypeLabel();
  const list = useExclusions(source, true);
  const [type, setType] = useState<string | null>(null);

  if (list.isError) {
    return (
      <QueryErrorRow error={list.error} onRetry={() => void list.refetch()} />
    );
  }
  if (!list.data) {
    return (
      <div className="space-y-2" data-slot="sync-exclusions-loading">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  const data = list.data;
  if (type) {
    return (
      <SyncExclusionType
        source={source}
        type={type}
        rules={data.rules.filter((r) => r.type === type)}
        onBack={() => setType(null)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4" data-slot="sync-exclusions">
      <BackButton label={t("settings.syncExclusions.title")} onClick={onBack} />
      <ListGroup>
        {data.types.map((each) => {
          const own = data.rules.filter((r) => r.type === each);
          const off = own.some((r) => !r.from);
          const ranges = own.filter((r) => r.from).length;
          return (
            <ListItem
              key={each}
              data-type={each}
              title={typeLabel(each)}
              meta={
                off
                  ? t("settings.syncExclusions.notSynced")
                  : ranges > 0
                    ? t("settings.syncExclusions.rangeCount", {
                        count: String(ranges),
                      })
                    : undefined
              }
              onSelect={() => setType(each)}
            />
          );
        })}
      </ListGroup>
      <DocsLink />
    </div>
  );
}

function DocsLink() {
  const { t } = useTranslations();
  return (
    <InlineAction asChild tone="muted" size="sm">
      <a
        href={SYNC_EXCLUSIONS_DOCS_HREF}
        target="_blank"
        rel="noopener noreferrer"
        data-slot="sync-exclusions-docs"
      >
        {t("settings.syncExclusions.docs")}
        <ExternalLink aria-hidden="true" />
      </a>
    </InlineAction>
  );
}

function SyncExclusionType({
  source,
  type,
  rules,
  onBack,
}: {
  source: string;
  type: string;
  rules: Rule[];
  onBack: () => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const typeLabel = useTypeLabel();
  const queryClient = useQueryClient();
  const offRule = rules.find((r) => !r.from) ?? null;
  const ranges = rules.filter((r) => r.from);
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");

  const refresh = (hidden: boolean) => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.integrationsSyncExclusions(source),
    });
    if (hidden) {
      void invalidateKeys(queryClient, measurementDependentKeys);
      void refetchInactiveDailyReads(queryClient);
    }
  };

  const add = useMutation({
    // Confirms in place: the switch turns, the range appears in the list.
    meta: CONFIRMS_INLINE,
    mutationFn: (body: Record<string, string>) =>
      apiPost<{ id: string; hidden: number }>(
        "/api/integrations/sync-exclusions",
        { source, type, ...body },
      ),
    onSuccess: ({ hidden }) => {
      setFromDay("");
      setToDay("");
      refresh(hidden > 0);
    },
    onError: (failure) =>
      showErrorToast(t("settings.syncExclusions.error"), { cause: failure }),
  });
  const remove = useMutation({
    // Confirms in place: the switch turns, the range leaves the list.
    meta: CONFIRMS_INLINE,
    mutationFn: (id: string) =>
      apiDelete(`/api/integrations/sync-exclusions/${encodeURIComponent(id)}`),
    onSuccess: () => refresh(false),
    onError: (failure) =>
      showErrorToast(t("settings.syncExclusions.error"), { cause: failure }),
  });

  const fromIso = dayBoundaryIso(fromDay, "start");
  const toIso = dayBoundaryIso(toDay, "end");
  const canAdd = !!fromIso && !!toIso && fromIso <= toIso && !add.isPending;
  const busy = add.isPending || remove.isPending;

  return (
    <div className="space-y-4" data-slot="sync-exclusion-type" data-type={type}>
      <BackButton label={typeLabel(type)} onClick={onBack} />
      <div className="divide-border/70 divide-y border-y">
        <SwitchRow
          id={`sync-exclusion-${type}`}
          label={t("settings.syncExclusions.sync")}
          checked={offRule === null}
          disabled={busy}
          onCheckedChange={(on) => {
            if (on && offRule) remove.mutate(offRule.id);
            if (!on && !offRule) add.mutate({});
          }}
          data-testid="sync-exclusion-switch"
        />
        {ranges.map((rule) => (
          <SettingRow
            key={rule.id}
            data-slot="sync-exclusion-range"
            label={t("settings.syncExclusions.rangeValue", {
              from: fmt.date(new Date(rule.from!)),
              to: fmt.date(new Date(rule.to!)),
            })}
            trailing={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-foreground"
                aria-label={t("settings.syncExclusions.removeRange")}
                disabled={busy}
                onClick={() => remove.mutate(rule.id)}
              >
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            }
          />
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`sync-exclusion-from-${type}`}>
            {t("settings.syncExclusions.from")}
          </Label>
          <DateField
            id={`sync-exclusion-from-${type}`}
            value={fromDay}
            onChange={setFromDay}
            range="past"
            max={toDay || undefined}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`sync-exclusion-to-${type}`}>
            {t("settings.syncExclusions.to")}
          </Label>
          <DateField
            id={`sync-exclusion-to-${type}`}
            value={toDay}
            onChange={setToDay}
            range="past"
            min={fromDay || undefined}
          />
        </div>
      </div>
      <p className="text-muted-foreground text-xs">
        {t("settings.syncExclusions.rangeConsequence")}
      </p>
      <SettingsCardActions>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canAdd}
          onClick={() => add.mutate({ from: fromIso!, to: toIso! })}
          data-testid="sync-exclusion-add-range"
        >
          {add.isPending ? (
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
          ) : null}
          {t("settings.syncExclusions.addRange")}
        </Button>
      </SettingsCardActions>
    </div>
  );
}
