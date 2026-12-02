import type { ReactNode } from "react";
import Link from "next/link";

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
 * between the header and it. Muted text, no card, no chip; a link reads as
 * a link by its underline on hover and its focus ring.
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
        "text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-sm",
        className,
      )}
    >
      {meta != null ? (
        <p data-slot="page-foot-meta" className="tabular-nums">
          {meta}
        </p>
      ) : null}
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          data-slot={link.slot ?? "page-foot-link"}
          className="hover:text-foreground focus-visible:ring-ring/50 inline-flex min-h-11 items-center rounded-sm underline-offset-4 transition-colors hover:underline focus-visible:ring-[3px] focus-visible:outline-none sm:min-h-9"
        >
          {link.label}
        </Link>
      ))}
    </div>
  );
}
