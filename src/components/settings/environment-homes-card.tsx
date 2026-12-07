"use client";

/**
 * Settings → Environment → Homes (v1.51, #1759).
 *
 * The saved homes, the active one marked, and the city search that adds one.
 * The first home becomes active at once; any later one is switched to with
 * "Make active", here or through the API with the home's id (copied from its
 * row, whose copy button says what the id is for). How a switch counts is
 * the docs' job, not a hint here.
 */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, MapPin, Trash2 } from "lucide-react";

import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

export interface GeocodeResult {
  lat: number;
  lon: number;
  label: string;
  timezone: string;
}

export interface SavedHomeDTO {
  id: string;
  lat: number;
  lon: number;
  label: string | null;
  timezone: string;
  createdAt: string;
}

export function EnvironmentHomesCard({
  homes,
  activeHomeId,
  activeSince,
  firstHomeDay,
  onChanged,
}: {
  homes: SavedHomeDTO[];
  activeHomeId: string | null;
  /** ISO instant the active home was activated. */
  activeSince: string | null;
  /** First UTC day a home counted for. */
  firstHomeDay: string | null;
  onChanged: () => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  // Whether a search finished for the current query, so a search without a
  // match says so instead of showing nothing.
  const [searched, setSearched] = useState(false);

  const search = useMutation({
    mutationKey: queryKeys.environmentGeocode("home"),
    mutationFn: () =>
      apiGet<{ results: GeocodeResult[] }>(
        `/api/environment/geocode?q=${encodeURIComponent(query)}`,
      ),
    onSuccess: (data) => {
      setResults(data.results);
      setSearched(true);
    },
    onError: (failure) =>
      showErrorToast(t("settings.sections.environment.searchError"), {
        cause: failure,
      }),
  });

  const add = useMutation({
    mutationKey: queryKeys.environment(),
    mutationFn: (loc: GeocodeResult) =>
      apiPost("/api/environment/homes", {
        lat: loc.lat,
        lon: loc.lon,
        label: loc.label,
        timezone: loc.timezone,
      }),
    onSuccess: () => {
      setResults([]);
      setQuery("");
      setSearched(false);
      onChanged();
      toast.success(t("settings.sections.environment.homeSaved"));
    },
    onError: (failure) =>
      showErrorToast(t("settings.sections.environment.saveError"), {
        cause: failure,
      }),
  });

  const activate = useMutation({
    mutationKey: queryKeys.environment(),
    mutationFn: (homeId: string) =>
      apiPut("/api/environment/homes/active", { homeId }),
    onSuccess: () => {
      onChanged();
      toast.success(t("settings.sections.environment.home.activated"));
    },
    onError: (failure) =>
      showErrorToast(t("settings.sections.environment.saveError"), {
        cause: failure,
      }),
  });

  const remove = useMutation({
    mutationKey: queryKeys.environment(),
    mutationFn: (homeId: string) =>
      apiDelete(`/api/environment/homes/${homeId}`),
    onSuccess: () => {
      onChanged();
      toast.success(t("settings.sections.environment.home.removed"));
    },
    onError: (failure) =>
      showErrorToast(t("settings.sections.environment.saveError"), {
        cause: failure,
      }),
  });

  return (
    <SettingsCard data-testid="environment-homes">
      <SettingsCardHeader
        anchor="home-location"
        icon={MapPin}
        title={t("settings.sections.environment.home.title")}
      />
      <div className="space-y-3">
        {homes.length > 0 ? (
          <ul className="divide-border/70 divide-y">
            {homes.map((home) => (
              <SavedHomeRow
                key={home.id}
                home={home}
                active={home.id === activeHomeId}
                activeSince={activeSince}
                busy={activate.isPending || remove.isPending}
                onActivate={() => activate.mutate(home.id)}
                onRemove={() => remove.mutate(home.id)}
              />
            ))}
          </ul>
        ) : (
          <EmptyState
            variant="plain"
            title={t("settings.sections.environment.home.none")}
          />
        )}
        {firstHomeDay ? (
          <p className="text-muted-foreground text-xs">
            {t("settings.sections.environment.home.since", {
              date: fmt.dateShortSmartCalendar(firstHomeDay),
            })}
          </p>
        ) : null}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim().length > 0 && !search.isPending) {
              search.mutate();
            }
          }}
        >
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearched(false);
            }}
            placeholder={t("settings.sections.environment.searchPlaceholder")}
            aria-label={t("settings.sections.environment.searchPlaceholder")}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={query.trim().length === 0 || search.isPending}
          >
            {t("settings.sections.environment.search")}
          </Button>
        </form>
        {searched && !search.isPending && results.length === 0 && (
          <EmptyState
            variant="plain"
            title={t("settings.sections.environment.noResults")}
          />
        )}
        {results.length > 0 && (
          <ul className="divide-border/70 divide-y">
            {results.map((r) => (
              <li
                key={`${r.lat},${r.lon},${r.label}`}
                className="flex items-center justify-between gap-2 py-2"
              >
                <span className="text-sm">{r.label}</span>
                <Button
                  type="button"
                  size="sm"
                  disabled={add.isPending}
                  onClick={() => add.mutate(r)}
                >
                  {t("settings.sections.environment.home.add")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsCard>
  );
}

/** One saved home: its name, whether it is active, and what can be done. */
function SavedHomeRow({
  home,
  active,
  activeSince,
  busy,
  onActivate,
  onRemove,
}: {
  home: SavedHomeDTO;
  active: boolean;
  activeSince: string | null;
  busy: boolean;
  onActivate: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const label = home.label ?? `${home.lat}, ${home.lon}`;
  // Outside the button tag, so the height ratchet reads the button alone.
  const removeIcon = <Trash2 className="size-4" aria-hidden />;
  const copyLabel = t("settings.sections.environment.home.copyId");

  async function copyId() {
    try {
      await navigator.clipboard.writeText(home.id);
      toast.success(t("settings.sections.environment.home.idCopied"));
    } catch (failure) {
      showErrorToast(t("settings.tokenCopyFailed"), { cause: failure });
    }
  }

  return (
    <li
      className="flex items-center gap-2 py-2"
      data-slot="environment-home-row"
      data-active={active}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{label}</span>
        {active && activeSince ? (
          <span className="text-muted-foreground block text-xs">
            {t("settings.sections.environment.home.activeSince", {
              date: fmt.dateShortSmartCalendar(activeSince.slice(0, 10)),
            })}
          </span>
        ) : null}
      </span>
      {active ? (
        <StatusChip tone="active" />
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={onActivate}
        >
          {t("settings.sections.environment.home.activate")}
        </Button>
      )}
      <TooltipProvider delayDuration={150}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`${copyLabel}: ${label}`}
              onClick={() => void copyId()}
            >
              <Copy className="size-4" aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{copyLabel}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {active ? null : (
        <ConfirmButton
          slot="home-remove"
          destructive
          size="icon"
          variant="ghost"
          ariaLabel={t("settings.sections.environment.home.remove")}
          label=""
          icon={removeIcon}
          pending={busy}
          title={t("settings.sections.environment.home.removeConfirmTitle")}
          body={t("settings.sections.environment.home.removeConfirmBody")}
          confirmLabel={t("settings.sections.environment.home.remove")}
          onConfirm={onRemove}
        />
      )}
    </li>
  );
}
