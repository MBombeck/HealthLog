"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, Plus, Wrench } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ListGroup } from "@/components/ui/list-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { SettingRows } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

/**
 * "Seite anpassen": the one home of a domain page's settings
 * (`domain-page-template.md` section 6). The wrench sits in the header, in
 * the same place on every domain page, and opens one sheet: a bottom sheet
 * on a phone, a dialog on a wide screen.
 *
 * The sheet holds up to four groups, always in this order and absent when
 * empty: Anzeige, Erfassung, Erinnerungen, Daten. Every row is a
 * `ListItem` with a switch, or its current value (`RowValue`) and a
 * chevron; a row that needs a form opens it as a second level of the same
 * sheet (`level`), with a back arrow and its own footer pair. No save
 * button: a switch acts at once.
 */

export type PageCustomizeGroupKey =
  "display" | "capture" | "reminders" | "data";

/**
 * The wrench in a page's header. It opens the page's sheet (`onClick`) or,
 * where the page's settings still live in Settings, leads there (`href`).
 * Glyph, colour, place and name are the same either way.
 */
export function PageCustomizeButton({
  label,
  ...target
}: ({ onClick: () => void } | { href: string }) & {
  /** What it customizes, where several stand in one list (the module rows). */
  label?: string;
}) {
  const { t } = useTranslations();
  const shared = {
    variant: "ghost",
    size: "icon",
    "data-slot": "page-customize",
    "aria-label": label ?? t("pageCustomize.title"),
    title: label ?? t("pageCustomize.title"),
    className: cn(
      "text-muted-foreground hover:text-foreground relative",
      "before:absolute before:-inset-1.5 before:content-['']",
    ),
  } as const;
  const glyph = <Wrench className="size-4.5" aria-hidden="true" />;
  return "href" in target ? (
    <Button asChild {...shared}>
      <Link href={target.href}>{glyph}</Link>
    </Button>
  ) : (
    <Button type="button" onClick={target.onClick} {...shared}>
      {glyph}
    </Button>
  );
}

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

/** One group of the sheet: its name above one card of rows. */
export function PageCustomizeGroup({
  group,
  children,
}: {
  group: PageCustomizeGroupKey;
  children: React.ReactNode;
}) {
  const { t } = useTranslations();
  const id = React.useId();
  return (
    <section
      data-slot="page-customize-group"
      data-group={group}
      aria-labelledby={id}
      className="space-y-2"
    >
      <h3 id={id} className="text-muted-foreground px-1 text-sm">
        {t(`pageCustomize.group.${group}`)}
      </h3>
      <ListGroup>{children}</ListGroup>
    </section>
  );
}

/**
 * The page's display choices inside the "Anzeige" group: the same setting
 * rows Settings > Arrangement shows, on the inset of the sheet's list rows.
 */
export function PageCustomizeRows({ children }: { children: React.ReactNode }) {
  return (
    <li>
      <SettingRows className="mx-0 md:mx-0 md:[&_[data-setting-row]]:px-4">
        {children}
      </SettingRows>
    </li>
  );
}

/** A second level of the sheet: a row's editor, with a back arrow. */
export interface PageCustomizeLevel {
  title: string;
  body: React.ReactNode;
  /** The editor's own footer pair. */
  footer?: React.ReactNode;
}

export function PageCustomizeSheet({
  open,
  onOpenChange,
  level,
  onBack,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The open second level, or null for the groups. */
  level?: PageCustomizeLevel | null;
  onBack?: () => void;
  /** The groups (`PageCustomizeGroup`), in the order above. */
  children: React.ReactNode;
}) {
  const { t } = useTranslations();
  const title = level ? (
    <span className="flex min-w-0 items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-slot="page-customize-back"
        aria-label={t("pageCustomize.back")}
        onClick={onBack}
        className="-ml-2"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
      </Button>
      <span className="truncate">{level.title}</span>
    </span>
  ) : (
    t("pageCustomize.title")
  );
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      footer={level?.footer}
    >
      <div
        data-slot="page-customize-sheet"
        data-level={level ? "2" : "1"}
        className="space-y-6"
      >
        {level ? level.body : children}
      </div>
    </ResponsiveSheet>
  );
}
