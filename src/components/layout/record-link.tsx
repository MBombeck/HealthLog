"use client";

import Link from "next/link";
import type { ComponentPropsWithoutRef } from "react";

import { useOpenHref } from "@/hooks/use-open-href";
import { cn } from "@/lib/utils";

/**
 * A box that leads to a page of the record: a link where that page is open,
 * and the same box without one inside a shared record that does not include
 * it. `linkClassName` holds what only a link has, its hover and focus styles.
 */
export function RecordLink({
  href,
  className,
  linkClassName,
  children,
  ...rest
}: Omit<ComponentPropsWithoutRef<"div">, "onClick"> & {
  href: string;
  linkClassName?: string;
}) {
  const open = useOpenHref()(href);
  return open ? (
    <Link
      href={open}
      className={cn(className, linkClassName)}
      {...(rest as Omit<ComponentPropsWithoutRef<typeof Link>, "href">)}
    >
      {children}
    </Link>
  ) : (
    <div className={className} {...rest}>
      {children}
    </div>
  );
}
