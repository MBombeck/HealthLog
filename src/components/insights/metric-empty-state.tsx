"use client";

import type { ReactNode } from "react";

import { EmptyState } from "@/components/ui/empty-state";

/**
 * The one empty state of an Insights metric page: a title and one next step
 * (capture it, or connect the source that brings it). No sentence and no
 * Coach button under it (`src/lib/data/shown.ts`).
 */
export interface MetricEmptyStateProps {
  /** Icon node (typically a `lucide-react` glyph). */
  icon: ReactNode;
  /** Empty-state headline (already localised). */
  title: string;
  /** Primary CTA, usually a `<Button asChild><Link/></Button>`. */
  cta: ReactNode;
}

export function MetricEmptyState({ icon, title, cta }: MetricEmptyStateProps) {
  return <EmptyState icon={icon} title={title} action={cta} />;
}
