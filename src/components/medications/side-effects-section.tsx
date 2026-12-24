"use client";

import { ClampedText } from "@/components/ui/clamped-text";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useMemo, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { showErrorToast } from "@/lib/errors/error-toast";
import { Loader2, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type { MedicationSideEffectCategory } from "@/generated/prisma/client";
import {
  SIDE_EFFECT_CATEGORY_LABEL_KEYS,
  type SideEffectTaxonomy,
} from "@/lib/medications/side-effects/resolve-taxonomy";
import { MedicationDetailSection } from "@/components/medications/medication-detail-section";
import { SideEffectLogSheet } from "@/components/medications/side-effect-log-sheet";
import { apiDelete, apiGetList } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * The side-effect log on the detail page of every medication: the entries of
 * the last 30 days, newest first, each with its category, name, severity,
 * day and note, and the sheet that adds one ({@link SideEffectLogSheet}).
 * What the medication offers and every entry's name come from the server.
 */

interface SideEffectRow {
  id: string;
  category: MedicationSideEffectCategory;
  entryLabel: string;
  severity: number;
  occurredAt: string;
  notes: string | null;
  /** A note is stored and the server could not open it. */
  notesUnreadable: boolean;
}

interface SideEffectsSectionProps {
  medicationId: string;
}

/** Entries per page of the side-effect list. */
const SIDE_EFFECTS_PAGE_SIZE = 50;

interface SideEffectPageParam {
  /** The window start, fixed when the first page loaded. */
  from: string;
  /** Exclusive upper bound: just after the oldest entry already shown. */
  to: string;
}

export function SideEffectsSection({ medicationId }: SideEffectsSectionProps) {
  const { t, locale } = useTranslations();
  const { canWriteDomain, canManageDomain } = useRecordCapabilities();
  const canAddSideEffect = canWriteDomain("medications");
  const canManageMedications = canManageDomain("medications");
  const fmt = useFormatters();
  const queryClient = useQueryClient();

  const [open, setOpen] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const listKey = queryKeys.medicationSideEffects(medicationId, locale);

  // The last 30 days, newest first, one page at a time. The window is fixed
  // when the first page loads; each further page asks for the entries before
  // the oldest one shown (`to` is exclusive, so the boundary instant is
  // re-asked one millisecond later and the overlap is dropped by id).
  const {
    data,
    isLoading,
    isError,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: listKey,
    initialPageParam: null as SideEffectPageParam | null,
    queryFn: async ({ pageParam }) => {
      const to = pageParam ? new Date(pageParam.to) : new Date();
      const from = pageParam
        ? new Date(pageParam.from)
        : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
      const range = `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
      const { data: payload, cap } = await apiGetList<{
        items: SideEffectRow[];
        taxonomy: SideEffectTaxonomy;
      }>(
        `/api/medications/${medicationId}/side-effects?${range}&limit=${SIDE_EFFECTS_PAGE_SIZE}`,
      );
      return { ...payload, cap, from: from.toISOString() };
    },
    getNextPageParam: (lastPage): SideEffectPageParam | undefined => {
      // The route says whether a row past the page exists; a page that is
      // exactly full is not a cut one.
      if (!lastPage.cap?.truncated) return undefined;
      const oldest = lastPage.items[lastPage.items.length - 1];
      return {
        from: lastPage.from,
        to: new Date(Date.parse(oldest.occurredAt) + 1).toISOString(),
      };
    },
    staleTime: 30 * 1000,
  });

  const deleteMutation = useMutation({
    mutationFn: async (logId: string) => {
      await apiDelete(`/api/medications/${medicationId}/side-effects/${logId}`);
      return true;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.medicationSideEffects(medicationId),
      });
    },
    // v1.16.4 — a failed delete used to fail silently, leaving the row
    // in place with no signal that the request was rejected.
    onError: (failure) => {
      showErrorToast(t("medications.sideEffects.deleteError"), {
        cause: failure,
      });
    },
  });

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: SideEffectRow[] = [];
    for (const page of data?.pages ?? []) {
      for (const row of page.items) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row);
      }
    }
    return out;
  }, [data]);

  // The newest answer names what the medication offers.
  const taxonomy = data?.pages[0]?.taxonomy;

  // Nothing noted, and nobody here who could note something.
  if (!canAddSideEffect && data && items.length === 0) return null;

  const headerExtras = (
    <>
      {items.length > 0 && (
        <span className="text-muted-foreground mr-2 font-normal">
          ({items.length})
        </span>
      )}
      {/* v1.36.x — noting a side effect is an admitted delegated write.
          Removing one that is already noted is not. */}
      {canAddSideEffect && (
        <Button
          size="sm"
          variant="outline"
          disabled={!taxonomy}
          onClick={() => setOpen(true)}
        >
          <Plus className="h-3.5 w-3.5" />
          {t("medications.sideEffects.addCta")}
        </Button>
      )}
    </>
  );

  return (
    <MedicationDetailSection
      titleId="side-effects-heading"
      title={t("medications.sideEffects.section")}
      headerExtras={headerExtras}
      dataSlot="medication-side-effects"
    >
      {isLoading && (
        <div className="text-muted-foreground flex items-center gap-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
          <span>{t("medications.sideEffects.loading")}</span>
        </div>
      )}

      {!isLoading && isError && (
        <QueryErrorCard error={error} onRetry={() => void refetch()} />
      )}

      {!isLoading && !isError && items.length === 0 && (
        <EmptyState
          variant="plain"
          title={t("medications.sideEffects.emptyState")}
        />
      )}

      {!isLoading && !isError && items.length > 0 && (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs">
            {t("medications.sideEffects.recentTitle")}
          </p>
          <ul className="space-y-1.5">
            {items.map((row) => (
              <li
                key={row.id}
                className="bg-muted/30 flex items-start justify-between gap-2 rounded-md px-2.5 py-2"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  {/* v1.4.28 — fixed-width date slot pinned to
                      the right of the row meta so the date stamp keeps
                      its column across rows. The category badge +
                      entry label + severity chip share the left-most
                      slot; the date claims a 4ch-wide right column. */}
                  <div className="flex items-start gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="text-xs">
                        {t(SIDE_EFFECT_CATEGORY_LABEL_KEYS[row.category])}
                      </Badge>
                      <span className="text-foreground truncate text-sm font-medium">
                        {row.entryLabel}
                      </span>
                      <Badge variant="secondary" className="text-xs">
                        {taxonomy?.severity.find(
                          (step) => step.value === row.severity,
                        )?.label ?? row.severity}
                      </Badge>
                    </div>
                    <p
                      // Narrowed from `w-[5.5rem]` (88 px) to
                      // `w-14` (56 px). The longest short-date variant
                      // ("15. Mai") fits inside 56 px with slack;
                      // recovering 32 px relieves the left slot's
                      // wrap rhythm at 320 px so the category badge +
                      // entry label + severity chip stop pushing the
                      // free-text notes off-screen.
                      className="text-muted-foreground w-14 shrink-0 text-right text-xs tabular-nums"
                      data-slot="side-effect-row-date"
                    >
                      {fmt.dateShortSmart(new Date(row.occurredAt))}
                    </p>
                  </div>
                  {row.notesUnreadable && (
                    <p className="text-muted-foreground text-sm">
                      {t("doctorReport.anamnesisUnreadable")}
                    </p>
                  )}
                  {row.notes && (
                    <ClampedText
                      text={row.notes}
                      lines={2}
                      slot="side-effect-row-notes"
                      className="text-foreground/80 text-sm"
                    />
                  )}
                </div>
                {canManageMedications && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-foreground size-11 shrink-0"
                    aria-label={t("medications.sideEffects.deleteCta")}
                    onClick={() => setPendingDeleteId(row.id)}
                    disabled={deleteMutation.isPending}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={isFetchingNextPage}
                onClick={() => void fetchNextPage()}
              >
                {isFetchingNextPage
                  ? t("common.loading")
                  : t("medications.sideEffects.loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {/* Themed confirm — replaces the native window.confirm so the delete
          gate matches every other destructive action in the app. */}
      <AlertDialog
        open={!!pendingDeleteId}
        onOpenChange={(o) => {
          if (!o) setPendingDeleteId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("medications.sideEffects.deleteConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("medications.sideEffects.deleteConfirmBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (pendingDeleteId) deleteMutation.mutate(pendingDeleteId);
                setPendingDeleteId(null);
              }}
              disabled={deleteMutation.isPending}
              aria-busy={deleteMutation.isPending || undefined}
              className="bg-destructive dark:bg-destructive/60 hover:bg-destructive/90 text-white"
            >
              {t("medications.sideEffects.deleteCta")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {open && taxonomy && (
        <SideEffectLogSheet
          medicationId={medicationId}
          taxonomy={taxonomy}
          open={open}
          onOpenChange={setOpen}
        />
      )}
    </MedicationDetailSection>
  );
}
