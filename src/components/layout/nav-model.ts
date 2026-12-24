import type { LucideIcon } from "lucide-react";

import { RAIL_ICONS as ICON } from "@/components/layout/destination-icons/rail";

import type { ModuleKey } from "@/lib/modules/registry";
import { isSurfaceVisible, surfaceModule } from "@/lib/modules/surface";
// The leaf module, not the `@/lib/record-settings` barrel, for the reason
// `auth-shell.tsx` gives: the barrel drags server-side schemas into the chrome.
import {
  recordSettingsLandingDestination,
  type SettingsRecordContext,
} from "@/lib/record-settings/classification";
import { isSharedRecordPathOpen } from "@/lib/navigation/shared-record";
import type { RecordViewer } from "@/lib/sharing/record-page-surfaces";
import type { ShareDomain } from "@/lib/sharing/scope";

/**
 * v1.17.1 — the single navigation information-model.
 *
 * Before this module the desktop sidebar and the mobile bottom-nav each
 * hand-curated their own destination list, and the two had drifted: the
 * sidebar listed Measurements / Mood inline but hid Workouts; the bottom
 * bar buried Measurements / Mood in "More" but promoted Workouts — and
 * the Coach, the stated differentiator, had no nav home on either. A user
 * who learned the product on one platform re-learned it on the other.
 *
 * This list is the ONE ordered destination model. Both bars render it:
 * the sidebar shows every entry in order; the bottom bar keeps its 5-slot
 * ergonomic shape (Home · Meds · capture · Insights · More) and derives
 * its "More" hub from the SAME list (every destination not already a
 * primary slot), so the two bars are re-skins of one story rather than
 * two curated lists that drift.
 */
export interface NavDestination {
  href: string;
  /** The rail group it is listed under (`NAV_GROUPS`). */
  group: NavGroupId;
  /** i18n key under the `nav.*` namespace. */
  tKey: string;
  icon: LucideIcon;
  /**
   * Stable onboarding-tour anchor. Matches `data-tour-id` lookups in the
   * spotlight tour — renaming silently breaks the cutout for that step.
   */
  tourId?: string;
  /**
   * v1.36.0 — is this destination part of what account sharing covers.
   *
   * `false` (the default, so the omission is the safe answer) means the entry
   * disappears while the browser is acting on somebody else's record. It is
   * PAINT and nothing else: the server refuses every non-delegable route under
   * a switch on its own, from a frozen allowlist that this file cannot reach
   * and does not mirror. Hiding the entry only spares a delegate a click that
   * ends in a refusal — both ends, always, and this is the cosmetic end.
   *
   * The line the flag draws is the design's (§4, §6): a delegate reads the
   * health RECORD, and never the account around it. So the tracking surfaces
   * are marked, and everything that configures, connects, exports, or asks an
   * AI about the account is not. AI is the one that looks arbitrary and is
   * not: server-managed LLM egress of the owner's data rides a consent the
   * owner gave for their own use, so those surfaces stay owner-only in v1.
   */
  sharedRecord?: boolean;
  /** A record-only view, intentionally absent from the actor's own nav. */
  sharedRecordOnly?: boolean;
}

/**
 * The rail's groups, in order: the one map the sidebar, the phone's More
 * sheet and the search palette read (#1113). Dashboard stands alone on top
 * without a heading; the three headings are plain labels, never a control, so
 * nothing can be hidden behind a closed group. Each group keeps one entry no
 * module can switch off (Measurements, Checkups, Insights), and a group whose
 * entries are all gone in a shared record loses its heading with them.
 */
export const NAV_GROUPS = [
  { id: "home", labelKey: null },
  { id: "tracking", labelKey: "nav.groups.tracking" },
  { id: "record", labelKey: "nav.groups.record" },
  { id: "analysis", labelKey: "nav.groups.analysis" },
] as const satisfies ReadonlyArray<{ id: string; labelKey: string | null }>;

export type NavGroupId = (typeof NAV_GROUPS)[number]["id"];

/** The heading key of a group, null for the unheaded top group. */
export function navGroupLabelKey(group: NavGroupId): string | null {
  return NAV_GROUPS.find((g) => g.id === group)?.labelKey ?? null;
}

/**
 * Visible destinations under their groups, in group order, entries in list
 * order. A group with no visible entry is left out, heading and all, so a
 * switched-off module leaves neither a gap nor an empty heading.
 */
export function groupNavDestinations<T extends { group: NavGroupId }>(
  items: ReadonlyArray<T>,
): Array<{ id: NavGroupId; labelKey: string | null; items: T[] }> {
  return NAV_GROUPS.map((g) => ({
    id: g.id,
    labelKey: g.labelKey,
    items: items.filter((item) => item.group === g.id),
  })).filter((g) => g.items.length > 0);
}

/**
 * The canonical ordered destination list, grouped (`NAV_GROUPS`): the entries
 * of a group sit together and the groups follow the map's order, which
 * `nav-model.test.ts` holds. A disabled module simply drops out; the rest keep
 * this order. Since #1113 Medications sits second, beside Measurements, and
 * Timeline opens the Analysis group.
 */
export const NAV_DESTINATIONS: ReadonlyArray<NavDestination> = [
  {
    href: "/",
    group: "home",
    sharedRecord: true,
    tKey: "nav.dashboard",
    icon: ICON.dashboard,
    tourId: "nav-dashboard",
  },
  {
    href: "/measurements",
    group: "tracking",
    sharedRecord: true,
    tKey: "nav.measurements",
    icon: ICON.measurements,
    tourId: "nav-measurements",
  },
  {
    href: "/medications",
    group: "tracking",
    sharedRecord: true,
    tKey: "nav.medications",
    icon: ICON.medications,
    tourId: "nav-medications",
    // v1.18.1 — medications graduated from a CORE domain to a toggleable
    // module; the nav entry now drops when the account turns the module off.
  },
  {
    href: "/mood",
    group: "tracking",
    sharedRecord: true,
    tKey: "nav.mood",
    icon: ICON.mood,
    tourId: "nav-mood",
  },
  // v1.25.0 — opt-in mental-health screeners (PHQ-9 / GAD-7), beside mood.
  // Owned by `mentalHealth` in the surface map. The destination is the dedicated
  // top-level `/mental-wellbeing` check-in surface (its own module page — it
  // no longer borrows the Insights tab strip / layout shell).
  {
    href: "/mental-wellbeing",
    group: "tracking",
    sharedRecord: true,
    tKey: "nav.mentalWellbeing",
    icon: ICON.mentalWellbeing,
    tourId: "nav-mental-wellbeing",
  },
  {
    href: "/cycle",
    group: "tracking",
    sharedRecord: true,
    tKey: "nav.cycle",
    icon: ICON.cycle,
    tourId: "nav-cycle",
  },
  // v1.17.1 — Vorsorge (preventive-care) gets a top-level nav home in the
  // clinical spine. It is a first-class tracking surface ("wann muss ich was
  // wo machen"), not pure configuration, so it belongs in the model both bars
  // render — not buried three taps deep under Settings → Reminders. The
  // Reminders hub still links to it; this is the direct front door.
  {
    href: "/care",
    group: "record",
    sharedRecord: true,
    tKey: "nav.vorsorge",
    icon: ICON.care,
    tourId: "nav-vorsorge",
    // v1.18.1 — deliberately owned by no module (absent from the surface
    // map). Unlike
    // labs / illness / cycle (opt-in clinical-spine verticals born off by
    // default), preventive-care reminders are a CORE surface available to
    // every account from birth: a reminder can target core vitals
    // (weight / BP / pulse) that are never behind a module toggle, and a
    // free-text "Großes Blutbild" reminder belongs to no module at all.
    // Gating the entry would orphan reminders the user can still create.
  },
  {
    href: "/labs",
    group: "record",
    sharedRecord: true,
    tKey: "nav.labs",
    icon: ICON.labs,
    tourId: "nav-labs",
  },
  // imaging exams, beside lab results. Owned by `imaging` in
  // the surface map (default-on); SURFACE-gated like `/vaccinations`.
  {
    href: "/imaging",
    group: "record",
    sharedRecord: true,
    tKey: "nav.imaging",
    icon: ICON.imaging,
    tourId: "nav-imaging",
  },
  {
    href: "/profile",
    group: "record",
    sharedRecord: true,
    sharedRecordOnly: true,
    tKey: "nav.profile",
    icon: ICON.medicalHistory,
    tourId: "nav-profile",
  },
  // v1.18.1 — the illness/condition journal sits in the clinical spine
  // next to Labs. Owned by `illness` in the surface map.
  {
    href: "/illness",
    group: "record",
    sharedRecord: true,
    tKey: "nav.illness",
    icon: ICON.illness,
    tourId: "nav-illness",
  },
  // The seizure diary, beside the illness journal. Owned by
  // the opt-in `seizures` module in the surface map, so it appears only once
  // the record switches the diary on.
  {
    href: "/seizures",
    group: "record",
    sharedRecord: true,
    tKey: "nav.seizures",
    icon: ICON.seizures,
    tourId: "nav-seizures",
  },
  // v1.37.3: the immunization log sits in the clinical spine beside Illness.
  // Owned by `vaccinations` in the surface map (default-on; it drops only when
  // a user turns it off). SURFACE-gated: the `/api/vaccinations*`
  // data routes stay reachable so a restore / import keeps working and
  // re-enabling finds every dose intact.
  {
    href: "/vaccinations",
    group: "record",
    sharedRecord: true,
    tKey: "nav.vaccinations",
    icon: ICON.vaccinations,
    tourId: "nav-vaccinations",
  },
  // v1.18.0 — Workouts and Recovery both left the left-nav: each already
  // surfaces as an Insights tab-strip pill (`/insights/workouts` gated on
  // a workout row, `/insights/recovery` always present), so neither is a
  // top-level `NAV_DESTINATIONS` entry any more.
  // v1.25.0 — inbound clinical documents sit in the clinical
  // spine after Illness. Owned by `inboundDocuments` in the surface map.
  {
    href: "/documents",
    group: "record",
    sharedRecord: true,
    tKey: "nav.documents",
    icon: ICON.documents,
    tourId: "nav-documents",
  },
  // The emergency card is not a destination here: it is set up once and then
  // waits in the background, so it opens from the account menu
  // (`NAV_ACCOUNT_MENU_DESTINATIONS` below) rather than taking a rail slot.
  // v1.42 (#613) — the life timeline, first under Analysis.
  // Owned by the opt-in `timeline` module in the surface map, so it appears
  // only once the person switches it on; on a phone it lands in the More hub
  // and takes no primary slot. A record read across sections: a delegate
  // holding the whole record sees it, a scoped grant never does.
  {
    href: "/timeline",
    group: "analysis",
    sharedRecord: true,
    tKey: "nav.timeline",
    icon: ICON.timeline,
    tourId: "nav-timeline",
  },
  // Insights belongs to no module: the `insights` key means AI analysis, and
  // the area is data, so switching AI analysis off leaves this entry standing.
  //
  // Insights and the Coach carry no `sharedRecord` flag, so they drop out
  // under a switch. The reason has changed since v1.36.0 and the old wording
  // ("non-delegable, server-side and here") is no longer true of the tiles:
  // twenty-seven `/api/insights/*` reads plus `/api/dashboard/summary` and
  // `/api/export/health-record` declare `("manage", "record")`, and the
  // AI-egress objection they were closed for is answered by construction —
  // the record resolver stamps `setDelegatedGenerationSuppressed`, so a
  // delegate reads what the owner's own account generated and causes no
  // egress.
  //
  // What keeps the door shut is the OVERVIEW's own reads rather than the
  // tiles': `/api/insights/layout` (`insights/layout/route.ts`) and
  // `/api/insights/generate` (`insights/generate/route.ts`) both resolve
  // `requireAuth()`, which refuses any switch at any level. Opening the entry
  // without deciding what those two mean for a delegate — whose saved layout,
  // and whether the briefing reads or regenerates — would hand a MANAGE
  // delegate a page whose chrome 403s while its tiles answer. That is a
  // decision about two more routes, not a flag on this one.
  //
  // The Coach stays closed on the original argument, unchanged:
  // `/api/insights/chat` is genuinely not delegable, and the page is a
  // generation surface rather than a read of one.
  {
    href: "/insights",
    group: "analysis",
    tKey: "nav.insights",
    icon: ICON.insights,
    tourId: "nav-insights",
  },
  // v1.17.1 — the Coach finally gets a single labeled nav home. It
  // was reachable from seven scattered entry points (FAB, hero CTA, empty
  // states, per-metric icons …) but nowhere in the nav, so a new user
  // could miss the differentiator entirely. The other entry points stay.
  {
    href: "/coach",
    group: "analysis",
    tKey: "nav.coach",
    icon: ICON.coach,
    tourId: "nav-coach",
  },
  {
    href: "/achievements",
    group: "analysis",
    sharedRecord: true,
    tKey: "nav.achievements",
    icon: ICON.achievements,
    tourId: "nav-achievements",
  },
];

/**
 * v1.17.1 (F-1 residue) — the shared UTILITY tail.
 *
 * Settings and Notifications are account utilities, not feature destinations:
 * on desktop they live in the sidebar footer + avatar menu, on mobile in the
 * top-bar user menu (ui-standards.md §10; the More hub carries features only).
 * They used to be a second hand-curated list on each bar — the exact drift the
 * one-model contract above set out to kill, just pushed down a level. This
 * list is the single source both bars consume, so the two surfaces can no
 * longer disagree on which utility links exist or in which order.
 *
 * Order is the footer/menu order: Settings → Notifications.
 *
 * Notifications is one place: Settings > Notifications, under the same name
 * and bell as its Settings row. The per-channel matrix is that page's last
 * group (`#per-channel`); `/notifications` forwards there.
 *
 * Admin is intentionally NOT here: it is a role-gated surface that never
 * appears under a switch, so it stays local to each bar.
 */
export interface NavUtilityDestination {
  id: "settings" | "notifications";
  href: string;
  /** i18n key under the `nav.*` namespace. */
  tKey: string;
  icon: LucideIcon;
}

export const NAV_UTILITY_DESTINATIONS: ReadonlyArray<NavUtilityDestination> = [
  {
    id: "settings",
    href: "/settings/account",
    tKey: "nav.settings",
    icon: ICON.settings,
  },
  {
    id: "notifications",
    href: "/settings/notifications",
    tKey: "nav.notifications",
    icon: ICON.notifications,
  },
];

/** Is this utility entry the Settings door, wherever it lands. */
export function isSettingsUtilityDestination(
  d: Pick<NavUtilityDestination, "id">,
): boolean {
  return d.id === "settings";
}

/**
 * The utility tail visible to this session. Both bars consume it, so the
 * sidebar footer and the mobile user menu share one definition.
 *
 * `record` is the shared record the browser is acting on, as its
 * server-resolved kind and grant level; absent or null is one's own record.
 *
 * Under a switch, Notifications is never offered: it is the delegate's own
 * device business, and its routes refuse. Settings is offered exactly when
 * the Settings shell would list at least one section for that record, and
 * it lands on the first section the shell lists — a managed profile at MANAGE
 * opens on its profile card, an adult share at MANAGE on the anamnesis page.
 * Both answers come from `recordSettingsLandingDestination`, which reads the
 * predicate the shell filters its own list with, so the entry cannot lead to
 * a page the shell refuses and cannot be missing where the shell has pages.
 * Every other shared context — READ, WRITE, a refused or pending switch —
 * gets no utility at all.
 */
export function visibleUtilityDestinations(
  opts: { record?: SettingsRecordContext | null } = {},
): NavUtilityDestination[] {
  const record = opts.record ?? null;
  if (record === null) return [...NAV_UTILITY_DESTINATIONS];
  const landing = recordSettingsLandingDestination(record);
  if (landing === null) return [];
  return NAV_UTILITY_DESTINATIONS.filter(isSettingsUtilityDestination).map(
    (d) => ({ ...d, href: `/settings/${landing}` }),
  );
}

/**
 * Record pages that open from the account menu rather than the rail.
 *
 * The emergency card (blood group, allergies, medications and contacts to show
 * a stranger, with its offline copy, wallet card and QR link) is set up once
 * and then lives in the background, so it takes no slot in the sidebar or the
 * phone's More sheet. It sits in both account menus beside the account
 * utilities, and stays reachable from Medical history, Settings > Health
 * record and the search palette.
 *
 * Unlike the utility tail these are pages OF THE RECORD, so inside a shared
 * record they follow their routes' rule (`RECORD_PAGE_SURFACES`) exactly as a
 * rail destination flagged `sharedRecord` does: the guardian of a managed
 * profile holds the profile's card, an adult's delegate never does. Core: no
 * module owns any of them.
 */
export interface NavAccountMenuDestination {
  href: string;
  /** i18n key under the `nav.*` namespace. */
  tKey: string;
  icon: LucideIcon;
}

export const NAV_ACCOUNT_MENU_DESTINATIONS: ReadonlyArray<NavAccountMenuDestination> =
  [
    {
      href: "/emergency-card",
      tKey: "nav.emergencyCard",
      icon: ICON.emergencyCard,
    },
  ];

/**
 * The account-menu record pages visible to this session. Both account menus
 * and the search palette read it, so the three cannot disagree about when the
 * emergency card is offered.
 */
export function visibleAccountMenuDestinations(
  opts: {
    sharedRecord?: boolean;
    sections?: readonly ShareDomain[] | null;
    record?: NavRecordContext | null;
  } = {},
): NavAccountMenuDestination[] {
  if (!opts.sharedRecord) return [...NAV_ACCOUNT_MENU_DESTINATIONS];
  const viewer = sharedViewer(opts.sections ?? null, opts.record ?? null);
  return NAV_ACCOUNT_MENU_DESTINATIONS.filter((d) =>
    isSharedRecordPathOpen(d.href, viewer),
  );
}

/**
 * A partial map of `ModuleKey → enabled`. This is the `modules` field
 * `GET /api/auth/me` returns (resolved server-side, with cycle + coach
 * already delegated). A `false` value hides the gated entry; a missing
 * key, an `undefined` map (auth not yet loaded), or `true` keeps it —
 * fail-open, mirroring the gate's default-on contract so a stale /me
 * payload never blanks the nav.
 */
export type ModuleVisibilityMap = Partial<Record<ModuleKey, boolean>>;

/**
 * The module that owns a destination, from the one surface map
 * (`nav:<href>` in `@/lib/modules/surface`), or `undefined` for a core
 * destination. The nav bars, the direct-URL notice and the tour all ask this,
 * so a page and its nav entry cannot disagree about which switch they follow.
 */
export function navDestinationModule(
  d: Pick<NavDestination, "href">,
): ModuleKey | undefined {
  return surfaceModule(`nav:${d.href}`);
}

/**
 * Whether a destination is visible under the given module map. Core
 * destinations (no owner in the surface map) always pass; an owned entry
 * passes unless its module resolves to an explicit `false`.
 *
 * `mounted` (default `true`) is the hydration gate the nav bars thread in.
 * The resolved module map rides the client-only `/api/auth/me` query, which
 * can still be unresolved on SSR and the first client paint. Reading the map
 * then would fail OPEN and flicker a disabled module's entry in for one frame
 * before the query lands and filters it out (the #418-class SSR/client
 * divergence). So before mount a gated entry is treated as hidden —
 * fail-CLOSED — making SSR and first paint identical (core-only); once
 * mounted the real map applies. The default keeps the pure helper fail-open
 * for non-component callers that pass a settled map.
 */
/**
 * The kind of record on screen and the grant's level, as the server resolved
 * them (`useRecordCapabilities`). Absent reads as an adult's record with no
 * level, which opens no page whose routes admit only a guardian.
 */
export type NavRecordContext = Pick<RecordViewer, "recordKind" | "level">;

function sharedViewer(
  sections: readonly ShareDomain[] | null,
  record: NavRecordContext | null,
): RecordViewer {
  return {
    inSharedRecord: true,
    recordKind: record?.recordKind ?? "shared",
    level: record?.level ?? null,
    sections,
  };
}

function isNavDestinationVisible(
  d: NavDestination,
  modules: ModuleVisibilityMap | undefined,
  mounted = true,
  sharedRecord = false,
  sections: readonly ShareDomain[] | null = null,
  record: NavRecordContext | null = null,
): boolean {
  if (sharedRecord) {
    const viewer = sharedViewer(sections, record);
    // #1615 — a managed profile's guardian holds the owner's rights, so the
    // destinations open to them whether or not sharing marks them; the path
    // gate alone decides (it keeps Settings and Admin to their own rules).
    const ownerRights =
      viewer.recordKind === "managed" &&
      viewer.level === "manage" &&
      sections === null;
    if (
      (!ownerRights && d.sharedRecord !== true) ||
      !isSharedRecordPathOpen(d.href, viewer)
    ) {
      return false;
    }
  }
  // The inverse marker: a destination that exists ONLY inside somebody else's
  // record (the read-only profile summary). Guarded on `!sharedRecord` rather
  // than reached only through the shared arm, which is what it relied on
  // before the module gate below started applying to a shared record too.
  if (!sharedRecord && d.sharedRecordOnly) return false;
  if (navDestinationModule(d) === undefined) return true;
  if (!mounted) return false;
  // The module map, and whose it is, is the whole point. A shared record used
  // to skip this line: the grant's scope decided which doors existed, and the
  // module map was the ACTOR's, which describes their own dashboard and must
  // not hide a domain the record granted. `GET /api/auth/me` now resolves the
  // map for the RECORD the session is inside (#939), so the objection is gone
  // and the line is the one that makes a guardian's toggle visible — without
  // it, turning Cycle off for a profile left the Cycle door standing in that
  // profile's own navigation. Scope decides which doors the grant opens;
  // this decides which of them the record tracks at all.
  return isSurfaceVisible(`nav:${d.href}`, modules);
}

/**
 * v1.36.0 — is this path part of what account sharing covers?
 *
 * Answers from the one destination list rather than from a second literal, so
 * the mobile bar's fixed slots, the sidebar and the shell's deep-link guard
 * cannot end up disagreeing about which surfaces a delegate is offered.
 *
 * Matches a destination and everything beneath it (`/measurements/123` rides
 * `/measurements`), with the dashboard matching exactly — otherwise `"/"`
 * would swallow every path in the app. A path no destination claims answers
 * `false`: a surface nobody has classified is not one to open inside somebody
 * else's record.
 */
export function isDestinationInSharedRecord(
  pathname: string,
  sections: readonly ShareDomain[] | null = null,
): boolean {
  return isSharedRecordPathOpen(pathname, sharedViewer(sections, null));
}

/**
 * The ordered destinations visible to this account — drops a module-gated
 * entry (mood, cycle, labs, coach, achievements …) when its module is
 * disabled in the account's resolved module map. Both bars start from this.
 * Cycle reads the delegated `cycle` key from the same map; `/insights` has
 * no owner (the `insights` key is AI analysis, not the area).
 *
 * v1.36.0 — `sharedRecord` drops every entry that is not part of what sharing
 * covers, so a delegate is not offered a door the server will shut. Paint
 * only; see the `sharedRecord` field's docblock.
 */
export function visibleNavDestinations(
  modules: ModuleVisibilityMap | undefined,
  mounted = true,
  sharedRecord = false,
  sections: readonly ShareDomain[] | null = null,
  record: NavRecordContext | null = null,
): NavDestination[] {
  return NAV_DESTINATIONS.filter((d) =>
    isNavDestinationVisible(
      d,
      modules,
      mounted,
      sharedRecord,
      sections,
      record,
    ),
  );
}

/**
 * The mobile bottom-nav's three always-visible primary slots
 * (Home · Meds · Insights). Every other feature destination falls into the
 * "More" hub. Kept here (not in the bar) so the headline F-1 invariant —
 * the hub is the shared feature list minus the primary slots, plus the
 * shared utility tail — is a tested model function, not inline bar logic.
 */
export const BOTTOM_NAV_PRIMARY_SLOT_HREFS: ReadonlyArray<string> = [
  "/",
  "/medications",
  "/insights",
];

export interface MobileMoreHubEntry {
  href: string;
  tKey: string;
  icon: LucideIcon;
  group: NavGroupId;
}

/**
 * The ordered "More" hub for the mobile bottom-nav: every visible feature
 * destination that isn't a primary slot, in model order. Feature destinations
 * only — the account utilities (Settings, Notifications) are NOT appended here.
 * They live solely in the user/avatar menu (mobile top-bar dropdown; desktop
 * sidebar avatar menu + footer), so surfacing them in the More hub too would
 * duplicate a utility across two menus reachable from the same screen. The
 * desktop sidebar renders the same feature list inline, so the two bars cannot
 * drift into two hand-curated feature lists.
 */
export function mobileMoreHubDestinations(opts: {
  modules: ModuleVisibilityMap | undefined;
  /** Hydration gate — see `isNavDestinationVisible`. Defaults to mounted. */
  mounted?: boolean;
  /** v1.36.0 — acting on somebody else's record. Defaults to own. */
  sharedRecord?: boolean;
  /** Server-resolved scope for the active shared record. */
  sections?: readonly ShareDomain[] | null;
  /** Server-resolved kind and level of the active shared record. */
  record?: NavRecordContext | null;
}): MobileMoreHubEntry[] {
  return visibleNavDestinations(
    opts.modules,
    opts.mounted ?? true,
    opts.sharedRecord ?? false,
    opts.sections ?? null,
    opts.record ?? null,
  )
    .filter((d) => !BOTTOM_NAV_PRIMARY_SLOT_HREFS.includes(d.href))
    .map((d) => ({ href: d.href, tKey: d.tKey, icon: d.icon, group: d.group }));
}

/**
 * The pages of one record, named by its kind, so opening it from the list
 * changes the title and is announced. The record's own name (a medication, a
 * marker) stays out: a title lands in the browser's history and its sync.
 */
const RECORD_PAGE_TITLES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/medications\/new$/, "medications.wizard.header.createTitle"],
  [/^\/medications\/[^/]+/, "palette.records.kind.medication"],
  [/^\/labs\/[^/]+\/values$/, "insights.scorePage.allValues"],
  [/^\/labs\/[^/]+$/, "palette.records.kind.lab"],
  [/^\/illness\/[^/]+$/, "palette.records.kind.condition"],
];

/**
 * The name a page takes in `document.title` from the navigation: a record's
 * page by its kind, any other by the most specific rail or account-menu
 * destination it sits under, the dashboard only at `/`. Null for a page no
 * destination claims; the surface that renders it names it
 * (`useDocumentTitle`).
 */
export function navRouteTitleKey(pathname: string): string | null {
  const record = RECORD_PAGE_TITLES.find(([path]) => path.test(pathname));
  if (record) return record[1];
  let best: { href: string; tKey: string } | null = null;
  for (const d of [...NAV_DESTINATIONS, ...NAV_ACCOUNT_MENU_DESTINATIONS]) {
    const matches =
      d.href === "/"
        ? pathname === "/"
        : pathname === d.href || pathname.startsWith(`${d.href}/`);
    if (matches && (best === null || d.href.length > best.href.length)) {
      best = d;
    }
  }
  return best?.tKey ?? null;
}

/**
 * Whether `href` is the active nav destination for the current `pathname`,
 * resolved against the full destination set so the most-specific entry
 * wins. Without this, a plain `startsWith("/insights")` would light up
 * Insights while the user is on its sibling `/insights/workouts`, which
 * is its own nav home (Coach lives at the top-level `/coach`).
 * The dashboard (`/`) only matches an exact path.
 */
export function isNavDestinationActive(
  href: string,
  pathname: string,
  destinations: ReadonlyArray<NavDestination> = NAV_DESTINATIONS,
): boolean {
  if (href === "/") return pathname === "/";
  const matches = (candidate: string) =>
    pathname === candidate || pathname.startsWith(`${candidate}/`);
  if (!matches(href)) return false;
  // A longer sibling that also matches is the more specific home — defer
  // to it (e.g. on `/insights/workouts`, `/insights` must NOT read active).
  const moreSpecific = destinations.some(
    (d) => d.href !== href && d.href.startsWith(`${href}/`) && matches(d.href),
  );
  return !moreSpecific;
}
