"use client";

import * as React from "react";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

/**
 * The page's add action: the filled button with the plus, last in the header.
 * It says "Hinzufügen" unless the page's own verb says more (`children`).
 *
 * On a phone it stays, except (`onPhone`):
 * - `hide`: the tab bar's plus opens this page's form directly
 *   (`captureKindForPath`) or offers it in the chooser (start page, timeline),
 *   so a second one in the header would be a double.
 * - `icon`: a detail page, whose header also holds the record's menu beside a
 *   title of any length; only the plus shows, the label stays its name.
 *
 * As the third control or later in the header it shows only the plus on a
 * phone, on every page: three controls and a word left no room for the title.
 *
 * It takes the button's own props, so it also works as the trigger of a menu
 * (`<DropdownMenuTrigger asChild>`). Guard: `header-add-pattern.test.ts`.
 */
export function PageAddButton({
  onPhone = "show",
  children,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "variant" | "asChild"> & {
  onPhone?: "show" | "hide" | "icon";
}) {
  const { t } = useTranslations();
  return (
    <Button
      type="button"
      data-slot="page-add"
      className={cn(
        "group/page-add shrink-0",
        onPhone === "hide" && "shell-mobile:hidden",
        onPhone === "icon" && "max-sm:min-w-11",
        "max-sm:nth-[n+3]:min-w-11",
        className,
      )}
      {...props}
    >
      <Plus className="size-4" aria-hidden="true" />
      <span
        className={cn(
          onPhone === "icon" && "max-sm:sr-only",
          "max-sm:group-nth-[n+3]/page-add:sr-only",
        )}
      >
        {children ?? t("common.add")}
      </span>
    </Button>
  );
}
