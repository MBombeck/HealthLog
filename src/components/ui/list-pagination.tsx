"use client";

import { useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormatters, useTranslations } from "@/lib/i18n/context";

/**
 * Parse what was typed into the page field. A whole number inside the list
 * lands on that page; a number past either end lands on the nearest end;
 * anything else (empty, text, a fraction) changes nothing.
 */
export function parsePageInput(raw: string, totalPages: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(n, 1), totalPages);
}

/**
 * The pager of a paged list (measurements, mood): first, previous, a page
 * field, next and last. One shape for every list. A long import leaves tens of
 * thousands of pages, so stepping one at a time is not a way to get anywhere:
 * the field takes a page number (Enter or leaving the field jumps), and the
 * two outer buttons go to either end. One row at 390 px: the field and its
 * "of N" on the left, the four buttons on the right.
 */
export function ListPagination({
  page,
  totalPages,
  goToPage,
}: {
  page: number;
  totalPages: number;
  goToPage: (updater: (p: number) => number) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  // The field holds a draft while it is being typed into; otherwise it shows
  // the current page. Keyed on the page, so a button press replaces a draft.
  const [draft, setDraft] = useState<{ page: number; value: string } | null>(
    null,
  );
  const value = draft && draft.page === page ? draft.value : String(page);

  const jumpTo = (target: number) => {
    setDraft(null);
    if (target !== page) goToPage(() => target);
  };

  const commit = () => {
    if (!draft) return;
    const target = parsePageInput(draft.value, totalPages);
    if (target === null) {
      setDraft(null);
      return;
    }
    jumpTo(target);
  };

  const atStart = page <= 1;
  const atEnd = page >= totalPages;

  return (
    <nav
      aria-label={t("common.pagination.label")}
      data-slot="list-pagination"
      className="flex items-center justify-between gap-2"
    >
      <form
        className="text-muted-foreground flex min-w-0 items-center gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          commit();
        }}
      >
        <Input
          type="text"
          inputMode="numeric"
          enterKeyHint="go"
          aria-label={t("common.pagination.pageNumber")}
          data-slot="measurement-list-page-input"
          className="w-16 text-center tabular-nums"
          value={value}
          onChange={(e) => setDraft({ page, value: e.target.value })}
          onBlur={commit}
          onFocus={(e) => e.currentTarget.select()}
        />
        <span className="whitespace-nowrap tabular-nums">
          {t("common.pagination.pageOfTotal", {
            total: fmt.integer(totalPages),
          })}
        </span>
      </form>
      <div className="flex shrink-0 gap-1">
        <Button
          variant="ghost"
          size="icon"
          disabled={atStart}
          onClick={() => jumpTo(1)}
          aria-label={t("common.pagination.first")}
        >
          <ChevronsLeft className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={atStart}
          onClick={() => jumpTo(page - 1)}
          aria-label={t("common.pagination.previous")}
        >
          <ChevronLeft className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={atEnd}
          onClick={() => jumpTo(page + 1)}
          aria-label={t("common.pagination.next")}
        >
          <ChevronRight className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={atEnd}
          onClick={() => jumpTo(totalPages)}
          aria-label={t("common.pagination.last")}
        >
          <ChevronsRight className="size-4" />
        </Button>
      </div>
    </nav>
  );
}
