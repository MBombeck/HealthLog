import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";

export interface PageFootLink {
  href: string;
  label: string;
  slot?: string;
}

/**
 * The foot of a page: where its meta line (a storage figure) and its
 * secondary destinations (the report documents behind the lab values, the
 * emergency card beside the profile) sit, under the content and never
 * between the header and it.
 *
 * One shape on every page: a hairline across the column, 40 px under the
 * last card (the distance between two groups), and under it one quiet line. A link ends in the glyph that says
 * where it goes: a chevron for a page of the app, an arrow for the
 * documentation. Without the line and the glyph a single muted word under a
 * page read as a caption that had lost its card. No card, no chip.
 */
export function PageFoot({
  links = [],
  meta,
  className,
}: {
  links?: ReadonlyArray<PageFootLink>;
  /** One quiet meta line (already formatted), before the links. */
  meta?: ReactNode;
  className?: string;
}) {
  if (links.length === 0 && meta == null) return null;
  return (
    <div
      data-slot="page-foot"
      className={cn(
        // `mt-10` collapses with the margin the column's `space-y-*` puts
        // under the last card, so the line is 40 px below it whatever the
        // column's own step is.
        "border-border/70 text-muted-foreground mt-10 flex flex-wrap items-center gap-x-6 gap-y-1 border-t pt-2 text-sm",
        className,
      )}
    >
      {meta != null ? (
        <p
          data-slot="page-foot-meta"
          className="flex min-h-11 items-center tabular-nums sm:min-h-9"
        >
          {meta}
        </p>
      ) : null}
      {links.map((link) => {
        const Glyph = /^https?:/.test(link.href) ? ArrowUpRight : ChevronRight;
        return (
          <Link
            key={link.href}
            href={link.href}
            data-slot={link.slot ?? "page-foot-link"}
            className="hover:text-foreground focus-visible:ring-ring/50 inline-flex min-h-11 items-center gap-1 rounded-sm underline-offset-4 transition-colors hover:underline focus-visible:ring-[3px] focus-visible:outline-none sm:min-h-9"
          >
            {link.label}
            <Glyph className="size-4 shrink-0" aria-hidden="true" />
          </Link>
        );
      })}
    </div>
  );
}
