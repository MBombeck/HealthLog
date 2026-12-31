"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Keyboard,
  LogOut,
  MoreVertical,
  PanelLeftClose,
  PanelLeftOpen,
  Shield,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AccountMenuRecordItems } from "@/components/layout/account-menu-record-items";
import { AccountSwitcherMenuItems } from "@/components/layout/account-switcher-menu";
import { openShortcutsHelp } from "@/components/layout/global-shortcuts";
import { medicationsPrefetchIntentProps } from "@/lib/queries/prefetch-medications";
import {
  RAIL_LIST_GAP,
  RAIL_SHORT_PY,
  RailNavGroups,
  railRowClass,
} from "@/components/layout/rail-nav-groups";
import { useNavCounts } from "@/hooks/use-nav-counts";
import {
  isSettingsUtilityDestination,
  type NavUtilityDestination,
  visibleNavDestinations,
  visibleUtilityDestinations,
} from "@/components/layout/nav-model";
import { RailLabel, RailTip } from "@/components/layout/rail-label";
import {
  PANEL_SLIDE,
  RAIL_ACCOUNT_BAND_CLASS,
  RAIL_BAND_INSET,
  RAIL_PADDING_SLIDE,
  RAIL_WIDTH_COLLAPSED,
  RAIL_WIDTH_EXPANDED,
  SHELL_HEADER_BAND,
} from "@/components/layout/shell-metrics";
import {
  RailNavList,
  useNavOverflows,
} from "@/components/layout/sidebar-nav-scroll";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/ui/logo";
import { useAuth, useLogout } from "@/hooks/use-auth";
import { accountName, nameInitials } from "@/lib/account-name";
import { useIsMobile } from "@/hooks/use-is-mobile";
import { useNavModules } from "@/hooks/use-nav-modules";
import { useMounted } from "@/hooks/use-mounted";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import {
  ThemeChoiceIcon,
  ThemeMenuItems,
} from "@/components/layout/theme-choice";
import { useTranslations } from "@/lib/i18n/context";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "healthlog-sidebar-collapsed";

/**
 * The expanded sidebar's content width: `w-64` minus the rail's 1 px
 * `border-r`, so the column fills the expanded rail exactly. Applied as a
 * floor while expanded, it keeps the content at its final layout during the
 * width transition (see the `sidebar-column` comment in the render).
 */
export const SIDEBAR_EXPANDED_CONTENT_WIDTH = "min-w-[calc(16rem-1px)]";

/**
 * The stored collapse choice: `true` / `false`, or `null` when this browser
 * has none (or storage is unavailable), which lets the viewport default decide.
 */
export function readSidebarCollapsedPref(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
    return stored === null ? null : stored === "true";
  } catch {
    return null;
  }
}

export function writeSidebarCollapsedPref(collapsed: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
  } catch {
    // Private mode or blocked storage: the choice lasts for this page only.
  }
}

/**
 * The sidebar footer's name-and-avatar block.
 *
 * A link into the account settings normally, and a plain block while this
 * browser is acting on somebody else's record. The block names the person at
 * the keyboard, and `/settings/account` inside a record is either refused (an
 * adult share) or the RECORD's profile card (a managed profile) — a door on
 * one's own name into somebody else's settings would mislabel both. A record
 * that has Settings pages reaches them through the footer Settings entry,
 * which is labelled as Settings and lands where the shell opens.
 *
 * In the folded rail it is only the picture on the menu's trigger, so it takes
 * neither the pointer nor the focus.
 */
function FooterIdentity({
  collapsed,
  sharedRecord,
  label,
  children,
}: {
  collapsed: boolean;
  sharedRecord: boolean;
  label: string;
  children: React.ReactNode;
}) {
  const className = cn(
    "flex min-w-0 flex-1 items-center gap-3 rounded-md transition-colors",
    collapsed && "pointer-events-none relative z-10",
  );
  if (sharedRecord) {
    return (
      <div className={className} inert={collapsed}>
        {children}
      </div>
    );
  }
  return (
    <Link
      href="/settings/account"
      inert={collapsed}
      className={cn("hover:bg-accent", className)}
    >
      {/* The purpose leads the accessible name; the visible name and email
          follow it, so the link is named by what it shows (WCAG 2.5.3). */}
      <span className="sr-only">{label}</span>
      {children}
    </Link>
  );
}

function SidebarUserSection({ collapsed }: { collapsed: boolean }) {
  const { user } = useAuth();
  const logout = useLogout();
  const { t } = useTranslations();
  const avatarUrl = user?.avatarUrl ?? null;
  // v1.36.0 — while this browser is acting on somebody else's record the
  // account surfaces are unreachable, so the avatar stops being a door into
  // them. It still names the person at the keyboard, which is exactly what a
  // switched session needs it to do.
  const sharedRecord = user?.accountAccess?.active != null;
  const menuUtilityItems = sharedRecord
    ? []
    : visibleUtilityDestinations().filter(
        (d) => !isSettingsUtilityDestination(d),
      );

  if (!user) return null;
  const name = accountName(user);

  const identityBlock = (
    <>
      <Avatar className="h-9 w-9 shrink-0">
        {avatarUrl && <AvatarImage src={avatarUrl} alt={name} />}
        <AvatarFallback className="bg-primary/15 text-primary text-xs font-medium">
          {nameInitials(name)}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{name}</p>
        {user.email && (
          <p className="text-muted-foreground truncate text-xs">{user.email}</p>
        )}
      </div>
    </>
  );

  const dropdownContent = (
    <DropdownMenuContent
      side="right"
      align="end"
      className="w-60"
      sideOffset={8}
    >
      {/* The user header is the direct route into the account
          settings. Clicking the avatar / name jumps straight to
          `/settings/account` rather than making the user hunt for a
          separate "Settings" entry. */}
      {sharedRecord ? (
        <div className="flex items-center gap-3 px-2 py-2">{identityBlock}</div>
      ) : (
        <DropdownMenuItem asChild>
          <Link
            href="/settings/account"
            className="flex cursor-pointer items-center gap-3 px-2 py-2"
          >
            {identityBlock}
          </Link>
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {/* The non-Settings utilities, from the list the phone's menu reads
          (Settings sits in the footer, the identity row above opens it).
          Empty inside somebody else's record. */}
      {menuUtilityItems.map((item) => {
        const Icon = item.icon;
        return (
          <DropdownMenuItem key={item.id} asChild>
            <Link href={item.href} className="cursor-pointer">
              <Icon className="mr-2 h-4 w-4" />
              {t(item.tKey)}
            </Link>
          </DropdownMenuItem>
        );
      })}
      {/* The emergency card: set up once, then out of the way, so it opens
          from here rather than from the rail. Inside a shared record it
          follows its routes' rule (a guardian yes, an adult's delegate no). */}
      <AccountMenuRecordItems />
      {/* v1.42 — the keyboard shortcuts, findable without knowing that `?`
          lists them. Desktop only, like this menu: the phone's account menu
          has no keyboard to describe. */}
      <DropdownMenuItem
        data-slot="open-keyboard-shortcuts"
        aria-keyshortcuts="?"
        onSelect={() => openShortcutsHelp()}
        className="cursor-pointer"
      >
        <Keyboard className="mr-2 h-4 w-4" />
        {t("shortcuts.menuEntry")}
        <DropdownMenuShortcut aria-hidden="true">?</DropdownMenuShortcut>
      </DropdownMenuItem>
      {/* The about section lives at the end of the settings shell nav;
          the avatar menu stays focused on account-level actions. */}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <ThemeChoiceIcon />
          <span className="ml-2">{t("nav.theme")}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <ThemeMenuItems />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {/* v1.36.0 — the records this account may open. Renders nothing when
          nobody has shared one, so the menu is unchanged for every account
          that does not use sharing. */}
      <AccountSwitcherMenuItems />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => logout.mutate()}
        className="text-destructive focus:text-destructive focus:bg-destructive/10 cursor-pointer"
      >
        <LogOut className="mr-2 h-4 w-4" />
        {t("nav.logout")}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );

  // One tree for both states, so the avatar stays where it is while the rail
  // folds: open, avatar and name lead to the account settings and the kebab
  // opens the menu; folded, the avatar itself opens it, because the trigger
  // lies under it at the size of a rail row's target.
  return (
    <div data-slot="sidebar-account" className={RAIL_ACCOUNT_BAND_CLASS}>
      <FooterIdentity
        collapsed={collapsed}
        sharedRecord={sharedRecord}
        label={t("nav.accountSettings")}
      >
        <Avatar className="h-8 w-8 shrink-0" aria-hidden="true">
          {avatarUrl && <AvatarImage src={avatarUrl} alt={name} />}
          <AvatarFallback className="bg-primary/15 text-primary text-xs font-medium">
            {nameInitials(name)}
          </AvatarFallback>
        </Avatar>
        <RailLabel collapsed={collapsed}>
          <span className="block truncate text-sm font-medium">{name}</span>
          {user.email && (
            <span className="text-muted-foreground block truncate text-xs">
              {user.email}
            </span>
          )}
        </RailLabel>
      </FooterIdentity>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t("nav.userMenu")}
          className={cn(
            "text-muted-foreground hover:text-foreground hover:bg-accent focus-visible:ring-ring/50 rounded-md transition-colors focus:outline-none focus-visible:ring-[3px]",
            collapsed
              ? "absolute top-1/2 left-[calc(0.625rem+var(--safe-area-left))] size-11 -translate-y-1/2"
              : "shrink-0 p-1.5",
          )}
        >
          <MoreVertical className={cn("h-4 w-4", collapsed && "invisible")} />
        </DropdownMenuTrigger>
        {dropdownContent}
      </DropdownMenu>
    </div>
  );
}

/**
 * The sidebar's collapse / expand control, drawn as a footer nav row.
 *
 * It sits at the bottom of the sidebar, directly above the footer entries
 * (Admin, then Settings), where the pointer already is when someone reaches
 * for the account utilities. Expanded, the row shows its label beside the
 * icon; collapsed, the rail tooltip names the action, like every other icon
 * in the rail. The `aria-label` always names what a press does next.
 */
export function SidebarCollapseToggle({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslations();
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const actionLabel = t(
    collapsed ? "nav.expandSidebarLabel" : "nav.collapseSidebarLabel",
  );
  return (
    <RailTip collapsed={collapsed} label={actionLabel}>
      <button
        type="button"
        onClick={onToggle}
        aria-label={actionLabel}
        aria-expanded={!collapsed}
        data-slot="sidebar-collapse-toggle"
        className={cn(
          railRowClass(collapsed),
          "text-muted-foreground hover:text-foreground hover:bg-accent focus-visible:ring-ring/50 w-full text-left outline-none focus-visible:ring-[3px]",
        )}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {/* Seen only while open, so it keeps the open rail's word as it fades. */}
        <RailLabel collapsed={collapsed}>{t("nav.collapseSidebar")}</RailLabel>
      </button>
    </RailTip>
  );
}

export function SidebarNav() {
  const pathname = usePathname();
  const { t } = useTranslations();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  // v1.16.7 — hover / focus intent on the medications link starts the
  // list request before the navigation commits, so the due-time cells
  // hydrate from a warm cache instead of serialising behind the chunk.
  const medsIntent = medicationsPrefetchIntentProps(queryClient);
  const isAdmin = user?.role === "ADMIN";
  // Match `/admin` exactly or any `/admin/...` sub-route for active-link
  // styling. Plain `startsWith("/admin")` would also flip for a
  // hypothetical future `/administrative` page, which is not the same
  // semantic surface. The Admin entry mirrors Settings: a single link
  // with no sub-item expansion in the global sidebar — `<AdminShell>`
  // renders its own per-section nav inside the page itself.
  const onAdminPage = pathname === "/admin" || pathname.startsWith("/admin/");
  // v1.17.1 — the sidebar renders the one shared destination model
  // (`nav-model.ts`), the same ordered list the mobile bottom-nav derives
  // its "More" hub from. v1.18.0 — entries are filtered by the account's
  // resolved module map (mood, cycle, labs, coach, achievements …); cycle +
  // coach are delegated server-side and already reflected in that map.
  // The module map rides the client-only `/api/auth/me` query, so it is not
  // settled on SSR or the first client paint. Gating the filter behind
  // `useMounted()` keeps SSR and first paint identical (core destinations
  // only) and stops a disabled module's entry from flickering in for one
  // frame before the query resolves; once mounted the real map applies.
  const mounted = useMounted();
  // v1.36.0 — while this browser is acting on somebody else's record, the nav
  // shows only what sharing covers. The server refuses the rest regardless;
  // dropping the entries spares a delegate a click that ends in a 403.
  const caps = useRecordCapabilities();
  const { inSharedRecord: sharedRecord, sections, recordKind, level } = caps;
  // The sections the grant may manage, bound from the server-resolved entry.
  // The Settings entry needs them: a record-content page is offered only when
  // the grant manages the section its forms write.
  const manageableDomains = user?.accountAccess?.active?.manageableDomains;
  // The Coach entry follows the `coach` AI capability, like every other
  // Coach entry point; the rest of the map is `modules` unchanged.
  const navModules = useNavModules();
  const visibleNavItems = useMemo(
    () =>
      visibleNavDestinations(navModules, mounted, sharedRecord, sections, caps),
    [navModules, mounted, sharedRecord, sections, caps],
  );
  const navCounts = useNavCounts(mounted);
  // Collapsed = the user's stored choice, or — with no stored choice — a
  // viewport default: tablet widths (md–lg, e.g. an iPad held upright)
  // fall back to the icon rail so the content column keeps its room; a
  // 256 px sidebar squeezes a 768 px viewport down to a 512 px column.
  // Everything is gated on `mounted` (same pattern as the module filter
  // above): SSR and the hydration render both paint the expanded shell,
  // the stored pref / viewport default applies on the first client render
  // after hydration settles. Branching earlier — localStorage or
  // matchMedia inside the initial render — is a React #418 hydration
  // mismatch, because the sidebar is only CSS-hidden below `md` and still
  // hydrates its DOM there.
  const tabletOrBelow = useIsMobile("lg");
  const [collapsedPref, setCollapsedPref] = useState<boolean | null>(
    readSidebarCollapsedPref,
  );
  const collapsed = mounted ? (collapsedPref ?? tabletOrBelow) : false;

  // False until the fold this browser remembers has been painted.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!mounted) return;
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => setSettled(true));
    });
    return () => cancelAnimationFrame(id);
  }, [mounted]);

  const navRef = useRef<HTMLElement | null>(null);
  const navEdges = useNavOverflows(navRef);
  const navOverflows = navEdges.overflows;

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsedPref(next);
    writeSidebarCollapsedPref(next);
  }

  // v1.17.1 (F-1 residue) — the sidebar footer utility links derive from
  // the SAME shared list the mobile user menu consumes, so the two surfaces
  // can no longer drift into two hand-curated utility lists. Notifications is
  // surfaced in the avatar menu (not the footer), so the footer takes every
  // utility entry except Notifications; Admin is the role-gated,
  // sidebar-only surface and is inserted separately below.
  //
  // Under a switch the list answers for the record on screen: a Settings
  // entry exactly when the Settings shell lists a section for it, pointing at
  // the first one (see `visibleUtilityDestinations`).
  const footerUtilityItems = useMemo(
    () =>
      visibleUtilityDestinations({
        record: sharedRecord
          ? { recordKind, level, manageableDomains: manageableDomains ?? [] }
          : null,
      }).filter((d) => d.id !== "notifications"),
    [sharedRecord, recordKind, level, manageableDomains],
  );

  function isUtilityActive(item: NavUtilityDestination) {
    // Settings matches the whole `/settings/*` shell; the rest match exact.
    return isSettingsUtilityDestination(item)
      ? pathname.startsWith("/settings")
      : pathname === item.href;
  }

  function renderFooterLink(
    link: { href: string; tKey: string; icon: NavUtilityDestination["icon"] },
    isActive: boolean,
    data?: Record<`data-${string}`, string>,
  ) {
    const Icon = link.icon;
    const label = t(link.tKey);
    return (
      <RailTip key={link.href} collapsed={collapsed} label={label}>
        <Link
          href={link.href}
          aria-current={isActive ? "page" : undefined}
          aria-label={collapsed ? label : undefined}
          {...data}
          className={cn(
            railRowClass(collapsed),
            isActive
              ? "bg-primary/10 text-primary"
              : "text-foreground hover:bg-accent",
          )}
        >
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          <RailLabel collapsed={collapsed}>{label}</RailLabel>
        </Link>
      </RailTip>
    );
  }

  function renderUtilityLink(item: NavUtilityDestination) {
    return renderFooterLink(
      item,
      isUtilityActive(item),
      isSettingsUtilityDestination(item)
        ? { "data-tour-id": "nav-settings", "data-slot": "nav-settings-link" }
        : undefined,
    );
  }

  return (
    <TooltipProvider delayDuration={0}>
      <aside
        aria-label={t("nav.sidebar")}
        className={cn(
          "bg-sidebar border-sidebar-border shell-desktop:flex shell-desktop:flex-col relative hidden h-full border-r pb-(--safe-area-bottom) pl-(--safe-area-left)",
          PANEL_SLIDE,
          // A stored fold is how the page opens, not something that happens.
          !settled && "[&,&_*]:transition-none!",
          collapsed ? RAIL_WIDTH_COLLAPSED : RAIL_WIDTH_EXPANDED,
        )}
      >
        {/* The rail animates its width; the content does not. Expanded, this
            column lays out at the final width from the first frame
            (`SIDEBAR_EXPANDED_CONTENT_WIDTH`) and the rail's
            `overflow-hidden` reveals it as the width grows. Laying the
            labels out against the growing width instead wrapped every
            multi-word label, pushed the list past the nav's height and its
            rows past its width, and the nav's `overflow-y-auto` painted both
            scrollbars for the length of the transition. Collapsing needs no
            floor: no label wraps (`RailLabel`) and no icon moves, so the
            rows only get shorter. */}
        <div
          data-slot="sidebar-column"
          className={cn(
            "flex h-full w-full flex-col",
            !collapsed && SIDEBAR_EXPANDED_CONTENT_WIDTH,
          )}
        >
          {/* Logo band. Height + bottom border come from `SHELL_HEADER_BAND`,
            which the top bar reads too, so the two borders draw one
            continuous line. The band owns the 4rem; the link inside
            stretches with `h-full` and never restates a height. */}
          <div
            data-slot="sidebar-header"
            className={cn(
              "border-sidebar-border",
              SHELL_HEADER_BAND,
              RAIL_BAND_INSET.header,
            )}
          >
            <Link
              href="/"
              aria-label={collapsed ? "HealthLog" : undefined}
              className="flex h-full items-center gap-2"
            >
              <Logo className="text-primary shrink-0" size={24} />
              <RailLabel
                collapsed={collapsed}
                className="text-lg font-bold tracking-tight"
              >
                HealthLog
              </RailLabel>
            </Link>
          </div>

          <RailNavList
            navRef={navRef}
            edges={navEdges}
            label={t("nav.mainNavigation")}
            className={cn(
              "py-3",
              RAIL_SHORT_PY,
              RAIL_PADDING_SLIDE,
              collapsed ? "px-1.5" : "px-3",
            )}
          >
            <RailNavGroups
              items={visibleNavItems}
              pathname={pathname}
              collapsed={collapsed}
              counts={navCounts}
              medsIntent={medsIntent}
            />
          </RailNavList>

          {/* Bottom utility links — the shared utility tail (minus
            Notifications, which lives in the avatar menu) with the
            role-gated Admin entry inserted before Settings. The collapse
            control heads the group, so it sits directly above Admin for an
            administrator and directly above Settings for everyone else. */}
          {/* On a short window the list scrolls under this group. Without an
              edge the last visible row ran straight into the Collapse row,
              cut off mid-entry, and read as the footer covering it (macOS
              hides the scrollbar that would have said otherwise). While the
              list overflows, the group draws the same hairline the user
              section does, so the boundary reads as a scroll edge. */}
          <div
            data-slot="sidebar-footer"
            data-nav-overflows={navOverflows ? "true" : undefined}
            className={cn(
              RAIL_LIST_GAP,
              "pb-1",
              RAIL_BAND_INSET.footer[collapsed ? "collapsed" : "expanded"],
              navOverflows && "border-sidebar-border border-t pt-1",
            )}
          >
            <SidebarCollapseToggle
              collapsed={collapsed}
              onToggle={toggleCollapsed}
            />
            {footerUtilityItems
              .filter((item) => !isSettingsUtilityDestination(item))
              .map((item) => renderUtilityLink(item))}
            {isAdmin
              ? renderFooterLink(
                  { href: "/admin", tKey: "nav.admin", icon: Shield },
                  onAdminPage,
                )
              : null}
            {footerUtilityItems
              .filter((item) => isSettingsUtilityDestination(item))
              .map((item) => renderUtilityLink(item))}
          </div>

          <SidebarUserSection collapsed={collapsed} />
        </div>
      </aside>
    </TooltipProvider>
  );
}
