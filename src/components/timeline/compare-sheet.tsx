"use client";

/** The comparison on a phone: a plain list of value, before and after. */
import { useState } from "react";

import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { Skeleton } from "@/components/ui/skeleton";

import {
  CompareAlongside,
  CompareEffectLink,
  CompareTable,
  CompareTooFew,
  useCompareTitle,
} from "./compare-parts";
import type { SeriesValueFormat } from "./series-format";
import type { Comparison } from "./use-comparison";

interface SheetLines {
  onRetry: () => void;
  today: string;
  seriesLabel: (key: string) => string;
  seriesColor: (key: string) => string;
  seriesFormat: SeriesValueFormat;
}

export function CompareSheet({
  open,
  onOpenChange,
  comparison,
  ...rest
}: SheetLines & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  comparison: Comparison | null;
}) {
  // Closing takes the comparison away; the sheet keeps its content while it
  // slides out.
  const [last, setLast] = useState(comparison);
  if (comparison && comparison !== last) setLast(comparison);
  const shown = comparison ?? last;
  if (!shown) return null;
  return (
    <CompareSheetBody
      open={open}
      onOpenChange={onOpenChange}
      comparison={shown}
      {...rest}
    />
  );
}

function CompareSheetBody({
  open,
  onOpenChange,
  comparison,
  today,
  onRetry,
  ...lines
}: SheetLines & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  comparison: Comparison;
}) {
  const { target, compare, error } = comparison;
  const { name, from } = useCompareTitle(target);
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={name}
      note={from}
    >
      <div className="space-y-4" data-slot="timeline-compare-sheet">
        {compare ? (
          <>
            <CompareTooFew compare={compare} />
            <CompareTable compare={compare} {...lines} />
            <CompareAlongside compare={compare} target={target} today={today} />
            <CompareEffectLink target={target} compare={compare} />
          </>
        ) : error ? (
          <QueryErrorRow error={error} onRetry={onRetry} />
        ) : (
          <Skeleton className="h-40 w-full" />
        )}
      </div>
    </ResponsiveSheet>
  );
}
