"use client";

import { BookOpen } from "lucide-react";

import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

/**
 * The one link from a section to its page on the docs site.
 *
 * A section says what it must in one short line and leaves the explanation
 * to the docs, so the link sits in the same place everywhere: beside the
 * section title, the size of the (i) trigger. The targets live in
 * `src/components/settings/section-docs.ts`; a missing target renders nothing.
 */
export function DocsLink({
  href,
  className,
}: {
  href: string | null | undefined;
  className?: string;
}) {
  const { t } = useTranslations();
  if (!href) return null;
  const label = t("common.docs");
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-slot="docs-link"
      aria-label={label}
      title={label}
      className={cn(
        "text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 -mx-2 -my-3 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-none",
        className,
      )}
    >
      <BookOpen className="size-4" aria-hidden="true" />
    </a>
  );
}
