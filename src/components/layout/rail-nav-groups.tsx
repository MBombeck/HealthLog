"use client";

/**
 * The rail's destination list: its row primitives, one destination row, and
 * the list under its group headings (`NAV_GROUPS`, #1113).
 *
 * Expanded, each group but the top one has a plain heading, never a control.
 * Collapsed, a hairline takes the heading's place at the same height and the
 * heading stays for screen readers, so no icon moves; every icon keeps its
 * tooltip and accessible name. A group whose entries are all switched off is
 * not drawn at all.
 */
import Link from "next/link";
import { useId } from "react";

import {
  groupNavDestinations,
  isNavDestinationActive,
  type NavDestination,
} from "@/components/layout/nav-model";
import { RailLabel, RailTip } from "@/components/layout/rail-label";
import { useTranslations } from "@/lib/i18n/context";
import type { medicationsPrefetchIntentProps } from "@/lib/queries/prefetch-medications";
import { cn } from "@/lib/utils";

/**
 * Height-based density for the rail. A 13-inch laptop at 100 % zoom leaves
 * the browser roughly 700–860 px, and the full destination list plus the
 * footer rows did not fit: the list scrolled, and on a classic-scrollbar
 * platform (Windows) the rail grew a native scrollbar with arrow buttons.
 * On short windows the rows close their gaps first, then step their height
 * down; tall windows keep the roomy default. Desktop-only by construction —
 * the rail is hidden below `md`, so the phone layout never sees these steps.
 *
 * Steps (rows are full-width, so the click target is the whole row):
 * - default: 40 px rows, 4 px apart
 * - max-height 940 px: gaps close (40 px pitch), the list padding tightens
 *   (the account band keeps the logo band's height, `RAIL_ACCOUNT_BAND`)
 * - max-height 820 px: 36 px rows, the group headings close up
 * - max-height 780 px: 28 px rows and the headings at their line height.
 *   A 1366 × 768 window has 640 px between the logo band and the account
 *   band, and the whole rail with every module on (17 destinations under
 *   three headings, then Collapse, Admin and Settings) needs 636 of them
 *   at this step; a 32 px row already leaves no room for the headings.
 *   Taken only where the alternative is rows hidden behind a scroll edge.
 */
// Disjoint height ranges, not nested max-heights: two arbitrary media
// variants on one property cascade in stylesheet order, not by how narrow
// the query is, so a nested pair let the 36 px step win on a 720 px window.
// The height steps apply to a mouse only. Under a finger (a touch tablet)
// the rows keep the 44 px touch floor and the list scrolls behind its fades
// instead. A phone held sideways never sees the rail: it keeps the phone
// shell (`shell-mobile`).
export const RAIL_ROW_HEIGHT =
  "min-h-10 pointer-coarse:min-h-11 [@media(hover:hover)_and_(pointer:fine)_and_(780px<height<=820px)]:min-h-9 [@media(hover:hover)_and_(pointer:fine)_and_(height<=780px)]:min-h-7";
/**
 * An expanded row's own padding, which sets its height wherever the floor
 * above is lower: a 20 px label plus 6 px each side is 32 px, so the 28 px
 * step drops the padding to 4 px. A finger keeps the 44 px floor regardless.
 */
const RAIL_ROW_PY = "py-1.5 [@media(height<=780px)]:py-1";
/**
 * The space above an expanded group's heading, and under it. Disjoint ranges
 * for the same reason as the row heights.
 */
const RAIL_GROUP_GAP =
  "mt-4 [@media(780px<height<=820px)]:mt-2 [@media(height<=780px)]:mt-1";
const RAIL_HEADING_PB = "pb-1 [@media(height<=780px)]:pb-0";
export const RAIL_LIST_GAP = "space-y-1 [@media(max-height:940px)]:space-y-0";
export const RAIL_SHORT_PY = "[@media(max-height:940px)]:py-1.5";

/**
 * Rail row: the icon, then the label (`RailLabel`), which the folded rail
 * clips. The icon stands 1.5rem from the rail's edge either way: folded, the
 * row takes on the 6 px its list gives up.
 */
export function railRowClass(collapsed: boolean): string {
  return cn(
    "flex items-center gap-3 overflow-hidden rounded-lg text-sm font-medium transition-[padding,color,background-color] duration-200 motion-reduce:transition-none",
    RAIL_ROW_HEIGHT,
    RAIL_ROW_PY,
    collapsed ? "px-4.5" : "px-3",
  );
}

/**
 * One destination in the rail. Collapsed, only the icon shows and the label
 * moves into a hover tooltip, so the link carries the label as its accessible
 * name: a tooltip exists only while hovered and names nothing. A count above
 * zero sits at the row's end (on the icon when collapsed) and joins the name.
 */
function RailNavLink({
  href,
  label,
  icon: Icon,
  tourId,
  collapsed,
  active,
  count,
  intent,
}: {
  href: string;
  label: string;
  icon: NavDestination["icon"];
  tourId?: string;
  collapsed: boolean;
  active: boolean;
  count: number;
  intent?: ReturnType<typeof medicationsPrefetchIntentProps>;
}) {
  const { t } = useTranslations();
  const name = count > 0 ? t("nav.dueCount", { label, count }) : label;
  return (
    <RailTip collapsed={collapsed} label={name}>
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        aria-label={collapsed || count > 0 ? name : undefined}
        data-tour-id={tourId}
        {...intent}
        className={cn(
          railRowClass(collapsed),
          "relative",
          active
            ? "bg-primary/10 text-primary"
            : "text-foreground hover:bg-accent",
        )}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {/* Nothing stands after it: a long name may use the row's padding. */}
        <RailLabel
          collapsed={collapsed}
          className={count > 0 ? undefined : "-mr-2"}
        >
          {label}
        </RailLabel>
        {count > 0 ? (
          <span
            // It changes its place, not its position: it appears at the icon
            // (or at the row's end) instead of crossing the rail.
            key={collapsed ? "icon" : "row"}
            aria-hidden="true"
            data-slot="nav-count"
            className={cn(
              "bg-primary text-primary-foreground text-2xs motion-safe:animate-in motion-safe:fade-in h-4 min-w-4 shrink-0 rounded-full px-1 text-center leading-4 font-semibold tabular-nums",
              collapsed
                ? "ring-sidebar absolute top-0.5 left-7.5 ring-2"
                : undefined,
            )}
          >
            {count}
          </span>
        ) : null}
      </Link>
    </RailTip>
  );
}

/** The destinations under their group headings. */
export function RailNavGroups({
  items,
  pathname,
  collapsed,
  counts,
  medsIntent,
}: {
  items: ReadonlyArray<NavDestination>;
  pathname: string;
  collapsed: boolean;
  counts: Readonly<Record<string, number>>;
  medsIntent: ReturnType<typeof medicationsPrefetchIntentProps>;
}) {
  const { t } = useTranslations();
  const id = useId();
  return (
    <>
      {groupNavDestinations(items).map((group, index) => {
        const headingId = `${id}-${group.id}`;
        return (
          <div
            key={group.id}
            role={group.labelKey ? "group" : undefined}
            aria-labelledby={group.labelKey ? headingId : undefined}
            data-slot="nav-group"
            data-group={group.id}
            className={cn(RAIL_LIST_GAP, index > 0 && RAIL_GROUP_GAP)}
          >
            {group.labelKey ? (
              <div
                id={headingId}
                data-slot="nav-group-heading"
                className={cn(
                  "text-muted-foreground relative flex px-3 text-xs font-medium tracking-wide uppercase",
                  RAIL_HEADING_PB,
                )}
              >
                <RailLabel collapsed={collapsed}>{t(group.labelKey)}</RailLabel>
                <span
                  aria-hidden="true"
                  data-slot="nav-group-line"
                  className={cn(
                    "bg-sidebar-border absolute inset-x-2.5 top-2 h-px transition-opacity duration-200 motion-reduce:transition-none",
                    !collapsed && "opacity-0",
                  )}
                />
              </div>
            ) : null}
            {group.items.map((item) => (
              <RailNavLink
                key={item.href}
                href={item.href}
                label={t(item.tKey)}
                icon={item.icon}
                tourId={item.tourId}
                collapsed={collapsed}
                active={isNavDestinationActive(item.href, pathname, items)}
                count={counts[item.href] ?? 0}
                intent={item.href === "/medications" ? medsIntent : undefined}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}
