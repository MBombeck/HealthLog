"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

const CARD_FLUSH_INSET = "px-4 py-2 md:px-6";

/**
 * The body of a settings or import card that rests on one read: a loading
 * line while it runs, the inset read-failure row with Retry when it fails,
 * and the card's own content once it has an answer. The card and its header
 * stay painted in all three (UI standards §6 and §13), so a failed read is
 * never an empty-looking card and a default is never shown as if it were the
 * stored value.
 *
 * `flush` is for a `<SettingsCard flush>` whose body is `SettingRows`: the
 * card has no padding of its own, so the loading line and the failure row
 * take the rows' inset.
 *
 * `rows` is how many setting rows the answer brings: the loading line holds
 * their height, so the cards below do not jump when it lands.
 */
export function CardQueryBody({
  query,
  slot,
  flush = false,
  rows,
  children,
}: {
  query: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
  };
  /** `data-slot` prefix of the loading line, for tests. */
  slot: string;
  flush?: boolean;
  rows?: number;
  children: ReactNode;
}) {
  const { t } = useTranslations();
  if (query.isError) {
    const row = (
      <QueryErrorRow
        inset
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
    return flush ? <div className={CARD_FLUSH_INSET}>{row}</div> : row;
  }
  if (query.isPending) {
    return (
      <div
        className={cn(
          "text-muted-foreground flex min-h-11 items-center gap-2 text-sm",
          flush && CARD_FLUSH_INSET,
        )}
        // One `SettingRow` is 56 px high (`min-h-14`).
        style={rows ? { minHeight: `${rows * 3.5}rem` } : undefined}
        data-slot={`${slot}-loading`}
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        {t("common.loading")}
      </div>
    );
  }
  return <>{children}</>;
}
