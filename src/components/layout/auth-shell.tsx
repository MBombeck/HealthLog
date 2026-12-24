"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { DayLayerMount } from "@/components/day/day-layer";
import { AchievementUnlockNotifier } from "@/components/gamification/achievement-unlock-notifier";
import { MaintainershipBanner } from "@/components/i18n/maintainership-banner";
import { LayoutCoachFab } from "@/components/insights/layout-coach-fab";
import { LayoutCoachMount } from "@/components/insights/layout-coach-mount";
import { TourLauncher } from "@/components/onboarding/tour-launcher";
import {
  clearCachesForSessionEnd,
  readWasAuthenticated,
  useAuth,
} from "@/hooks/use-auth";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useRecordSessionTransition } from "@/hooks/use-record-session-transition";
import { signInHref } from "@/lib/api/read-failure";
import { useTranslations } from "@/lib/i18n/context";
import { CoachLaunchProvider } from "@/lib/insights/coach-launch-context";
import { clearOfflineCachesForSessionEnd } from "@/lib/pwa/query-persister";
// The leaf module, not the `@/lib/record-settings` barrel. This shell wraps
// every authenticated route, and the barrel also re-exports the managed
// settings-patch schemas — so one destination predicate that reads a slug
// dragged Zod, the module registry and three validation modules into the
// eager client bundle of all of them. `classification` carries a type import
// and nothing else.
import { isManageDelegateSettingsDestination } from "@/lib/record-settings/classification";
import { isSharedRecordPathOpen } from "@/lib/navigation/shared-record";
import { useShellDocumentTitle } from "@/lib/navigation/route-title";
import { navRouteTitleKey } from "./nav-model";
import { BottomNav } from "./bottom-nav";
import { GlobalShortcuts } from "./global-shortcuts";
import { CommandPaletteMount } from "@/components/command-palette/command-palette.lazy";
import { DemoBanner } from "./demo-banner";
import { OfflineBanner } from "./offline-banner";
import { SharedRecordBanner } from "./shared-record-banner";
import { MfaEnrollmentBanner } from "./mfa-enrollment-banner";
import { ShellStripOutlet } from "./shell-dock";
import { ShellSidePanelOutlet } from "./shell-side-panel";
import { SharedRecordUnavailable } from "./shared-record-unavailable";
import {
  ModulePageGate,
  switchedOffModule,
} from "@/components/layout/module-page-gate";
import { cn } from "@/lib/utils";
import { isFullBleedPage, pageWidth } from "./full-bleed";
import { useDocumentScrollMode } from "./document-scroll-mode";
import {
  MAIN_CONTENT_WRAPPER_CLASS,
  MAIN_SCROLL_CLASS,
  SHELL_ROOT_CLASS,
} from "./shell-metrics";
import { isOnboardingPathname } from "@/lib/onboarding/wizard-steps";
import { RecordScopeHydrationGate } from "./record-scope-hydration-gate";
import { SidebarNav } from "./sidebar-nav";
import { TopBar } from "./top-bar";

// v1.4.27 — `/about` joins the public-path list so the GeoLite2
// CC BY-SA 4.0 attribution stays reachable for unauthenticated
// visitors. The `/about` route is already registered in `proxy.ts`
// PUBLIC_PATHS; this constant gates the client-side auth shell, and
// both lists must agree or the route round-trips through the
// sign-in redirect.
const PUBLIC_PATHS = [
  // The whole `/auth/` family, exactly as `proxy.ts` admits it. Listed as the
  // prefix rather than as `/auth/login` + `/auth/register`: the edge already
  // lets every path under it through without a session, so a future auth page
  // that the shell did not know about would mount the protected branch and
  // bounce its own visitor to the sign-in it is trying to replace.
  "/auth/",
  "/privacy",
  "/about",
  // v1.11.0 — the public clinician view renders its own standalone chrome
  // (no nav / coach / auth gate). Listed here so the shell hands it through
  // bare; the route is also in `proxy.ts` PUBLIC_PATHS so it never round-trips
  // the sign-in redirect.
  "/c/",
  // v1.17.0 — the invite universal-link landing is a server redirect onto
  // `/auth/register?invite=…`. It is public in `proxy.ts`, and it must be
  // public here too: Next streams this shell before the redirect resolves,
  // so without the entry the shell classifies the route as protected and
  // `router.replace("/auth/login")` wins the race against the redirect.
  "/invite/",
  // v1.42 (#959) — the managed-profile handover link is an edge redirect onto
  // `/auth/claim?token=…`, public in `proxy.ts` for the same reason as
  // `/invite/`.
  "/claim/",
];

/**
 * `<main id="main-content">` is the app shell's one scroller and stays mounted
 * across routes, so its offset would carry from page to page, and the
 * browser's own restoration on Back moves only the document, never `<main>`.
 * A forward navigation starts at the top; Back and Forward return to the
 * offset that entry was left at.
 */
function useShellScrollMemory(pathname: string): void {
  // Recorded while scrolling: once the pathname has changed, `<main>` holds
  // the next page and the offset is gone.
  const offsets = useRef(new Map<string, number>());
  // Set by `popstate` for the entry it lands on, taken by the next render.
  const restore = useRef<{ url: string; top: number } | null>(null);
  useEffect(() => {
    const here = () => `${location.pathname}${location.search}`;
    const remember = (event: Event) => {
      const el = event.target;
      if (el instanceof HTMLElement && el.id === "main-content") {
        offsets.current.set(here(), el.scrollTop);
      }
    };
    const recall = () => {
      restore.current = { url: here(), top: offsets.current.get(here()) ?? 0 };
    };
    const capture = { capture: true, passive: true } as const;
    document.addEventListener("scroll", remember, capture);
    window.addEventListener("popstate", recall);
    return () => {
      document.removeEventListener("scroll", remember, capture);
      window.removeEventListener("popstate", recall);
    };
  }, []);

  useEffect(() => {
    const target = restore.current;
    restore.current = null;
    const main = document.getElementById("main-content");
    if (target?.url !== `${location.pathname}${location.search}`) {
      if (main) main.scrollTop = 0;
      // The body-scrolled shells (sign-in, setup, legal pages) scroll the
      // document instead.
      window.scrollTo(0, 0);
      return;
    }
    if (!main) return;
    // A list still painting its skeleton is shorter than the offset; keep
    // trying until it has the height, for at most three seconds, and stop as
    // soon as the person scrolls themselves.
    const until = performance.now() + 3000;
    let frame = 0;
    const stop = () => cancelAnimationFrame(frame);
    const inputs = ["wheel", "touchstart", "keydown", "pointerdown"];
    const apply = () => {
      main.scrollTop = target.top;
      if (main.scrollTop < target.top - 1 && performance.now() < until) {
        frame = requestAnimationFrame(apply);
      }
    };
    for (const type of inputs) window.addEventListener(type, stop, true);
    apply();
    return () => {
      stop();
      for (const type of inputs) window.removeEventListener(type, stop, true);
    };
  }, [pathname]);
}

/**
 * The page's name in `document.title` from the navigation, so the route
 * announcer speaks a navigation (`route-title.ts`). Only where the app shell
 * renders the page: the sign-in, setup and legal pages name themselves.
 */
function useNavDocumentTitle(appShell: boolean, pathname: string): void {
  const { t } = useTranslations();
  const key = appShell ? navRouteTitleKey(pathname) : null;
  useShellDocumentTitle(key === null ? null : t(key));
}

/**
 * A session that ended without passing through the shell's session-end wipe
 * (an expired cookie the edge sent straight to the sign-in page, a sign-in
 * page opened directly) left the previous account's offline copies on this
 * device. Clear them on every `/auth/*` page once the server has said there is
 * no session, before anyone signs in. Once per signed-out stretch, and never
 * on an answer that is not a verdict (offline, 5xx).
 */
function useSignInPageOfflineWipe(pathname: string): void {
  const { isAuthenticated, isAuthUnknown, isLoading } = useAuth();
  const cleared = useRef(false);
  useEffect(() => {
    if (isAuthenticated) {
      cleared.current = false;
    } else if (
      !isLoading &&
      !isAuthUnknown &&
      pathname.startsWith("/auth/") &&
      !cleared.current
    ) {
      cleared.current = true;
      void clearOfflineCachesForSessionEnd();
    }
  }, [isLoading, isAuthenticated, isAuthUnknown, pathname]);
}

export function AuthShell({
  children,
  demoMode = false,
}: {
  children: React.ReactNode;
  /**
   * True when the instance runs with `DEMO_MODE=true` (resolved by the
   * server-side root layout). Renders the persistent demo banner above
   * the app chrome so a visitor knows mutations won't persist.
   */
  demoMode?: boolean;
}) {
  const { user, isAuthenticated, isAuthUnknown, isLoading } = useAuth();
  const { t } = useTranslations();
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const recordSessionTransition = useRecordSessionTransition();

  const isPublicPage = PUBLIC_PATHS.some((p) => pathname.startsWith(p));
  // v1.4.26 — `/privacy` is a long-form legal page that brings its own
  // header + footer. Centering it inside the public-page wrapper would
  // squash a 3000-word policy into a "login card" layout, so we let it
  // render edge-to-edge while still resolving as a public page for the
  // auth gate above.
  // v1.4.27 — `/about` has the same shape, so it joins the standalone list.
  // v1.11.0 — the clinician view (`/c/*`) renders edge-to-edge with its own
  // chrome, like the legal pages. The emergency card's view (`/e/*`) is a
  // route that answers its own document and never mounts this shell.
  const isStandalonePublicPage =
    pathname.startsWith("/privacy") ||
    pathname.startsWith("/about") ||
    pathname.startsWith("/c/");
  const isAdminPage = pathname.startsWith("/admin");
  // v1.36.0 — is this browser inside somebody else's record. Read from the
  // capability hook rather than off `accountAccess.active` directly: the shell
  // decides what to mount and the surfaces beneath it decide what to offer,
  // and the two disagreeing is the whole class of defect this hook exists to
  // close.
  const {
    inSharedRecord,
    recordKind,
    level,
    sections,
    accessRefused,
    recordSessionPending,
  } = useRecordCapabilities();
  // A shared record has a deliberately small Settings surface of its own, and
  // which routes belong to it depends on the record.
  //
  // A managed profile keeps the whole `/settings` family reaching its
  // record-aware gate: guardian configuration lives there and the gate refuses
  // per destination.
  //
  // v1.37.0 — an ordinary shared record at MANAGE reaches exactly the
  // destinations classified `manage-writable`, which today is Settings →
  // Anamnese and nothing else. That is not a widening of what a delegate may
  // do: `POST /api/allergies` and `POST /api/family-history` already resolve
  // `requireRecordAuth("manage", "profile")` and have done since the level
  // shipped. What was missing was any page from which to call them, and an
  // admitted write with no reachable caller is the half-wired state this
  // repository keeps rediscovering. Every other `/settings` path in an adult
  // share stays in the generic refusal branch, at every level.
  const settingsSlug = pathname.startsWith("/settings")
    ? (pathname.split("/")[2] ?? "")
    : null;
  const isRecordSettingsPath =
    settingsSlug !== null &&
    (recordKind === "managed" ||
      (level === "manage" &&
        isManageDelegateSettingsDestination(settingsSlug)));
  // v1.36.0 — a page sharing does not cover, reached by bookmark or back
  // button: the panel below explains it instead of a row of 403 cards. Paint
  // only. A page of parts (emergency card, Health record) opens when one part's
  // route rule admits the record on screen (`RECORD_PAGE_SURFACES`).
  const viewer = { inSharedRecord, recordKind, level, sections };
  const outsideSharedRecord =
    inSharedRecord &&
    !isSharedRecordPathOpen(pathname, viewer) &&
    !isRecordSettingsPath;
  const fullBleed = isFullBleedPage({
    pathname,
    outsideSharedRecord,
    moduleOff: switchedOffModule(pathname, user?.modules) !== undefined,
  });
  // The whole setup flow, not only its front door: every screen lives under
  // `/onboarding/<step>`, and an exact match here put the
  // questions inside the full app chrome, sidebar and all.
  const isOnboardingPage = isOnboardingPathname(pathname);
  const showUnlockNotifier = isAuthenticated && !isPublicPage && !!user?.id;

  // Who scrolls the page, on `<html>` (`document-scroll-mode.ts`).
  const isBodyScrolled = isPublicPage || isOnboardingPage;
  const rendersAppShell =
    !isBodyScrolled &&
    !accessRefused &&
    !isLoading &&
    isAuthenticated &&
    recordSessionTransition.phase === "ready" &&
    !recordSessionPending;
  useDocumentScrollMode(
    isBodyScrolled ? "body" : rendersAppShell ? "shell" : null,
  );

  useShellScrollMemory(pathname);
  useNavDocumentTitle(rendersAppShell && !outsideSharedRecord, pathname);

  // Session END on a protected page (`/api/auth/me` answered 401/403): wipe
  // every client cache, since the QueryClient outlives navigation and health
  // data is not user-scoped, then go to the sign-in page. Logout does the same
  // from `useLogout`; this covers the expiry path it never runs through. No
  // verdict (`isAuthUnknown`: offline, 5xx, no marker) never wipes: a wipe on
  // a network failure is what used to destroy the offline caches.
  //
  // The target is fixed once per signed-out stretch, before the wipe clears
  // the marker it reads (the refetch that follows runs this again). A session
  // that ended on its own returns here after the next sign-in; a deliberate
  // sign-out already cleared the marker, so the next person gets a bare page.
  const signInTarget = useRef<string | null>(null);
  useEffect(() => {
    if (isAuthenticated || isPublicPage) signInTarget.current = null;
    if (!isLoading && !isAuthenticated && !isPublicPage) {
      signInTarget.current ??= readWasAuthenticated()
        ? signInHref()
        : "/auth/login";
      if (!isAuthUnknown) clearCachesForSessionEnd(queryClient);
      router.replace(signInTarget.current);
    }
  }, [
    isLoading,
    isAuthenticated,
    isAuthUnknown,
    isPublicPage,
    router,
    queryClient,
  ]);
  useSignInPageOfflineWipe(pathname);

  useEffect(() => {
    if (
      !isLoading &&
      isAuthenticated &&
      isAdminPage &&
      user?.role !== "ADMIN"
    ) {
      router.replace("/");
    }
  }, [isLoading, isAuthenticated, isAdminPage, user?.role, router]);

  // v1.4.22 — onboarding redirect moved to proxy.ts so it lands on
  // the first server response instead of post-hydration. The proxy
  // reads the `hl_onboarding` cookie (mirrored from the DB by the auth
  // routes) and 307s to /onboarding before this shell ever paints. The
  // previous `useEffect`-based redirect caused a brief dashboard flash
  // for users with `onboardingCompletedAt === null`.

  // Public pages (login, register) — render without any nav. Resolved
  // BEFORE the auth-loading gate: a public page never needs the
  // `/api/auth/me` round-trip to paint, so blocking it on `isLoading`
  // only delayed the login form behind a spinner.
  if (isPublicPage) {
    // Long-form legal pages render edge-to-edge with their own chrome.
    if (isStandalonePublicPage) {
      return <>{children}</>;
    }
    // `min-h-dvh`, not `h-dvh`: a phone held sideways is ~390 px tall, and
    // a sign-in form that is taller than a fixed-height box centres out of
    // it at the top, where nothing can scroll back to it. A minimum lets the
    // box grow and the document scroll. The safe-area band (painted behind
    // the status bar, see globals.css) and padding keep the form clear.
    return (
      <div className="shell-safe-area flex min-h-dvh flex-col pb-(--safe-area-bottom)">
        {demoMode ? <DemoBanner /> : null}
        <main
          id="main-content"
          className="flex flex-1 items-center justify-center px-4 py-6"
        >
          {children}
        </main>
      </div>
    );
  }

  // A refused record context comes FIRST, ahead of the hydration gate.
  //
  // Both used to be checked in the other order, and it mattered: the gate is a
  // bare spinner with no controls, which is right for a transition that ends on
  // its own and wrong for a state that does not. A refusal — a malformed access
  // block, or a selector pointed at a record whose grant has lapsed — reports
  // the same thing on every `/api/auth/me`, so behind the gate it renders as a
  // permanent "Loading…" with no way out. Ahead of it, the same state renders
  // the refusal door, which carries the button back to one's own record.
  //
  // Safe against the loading race by construction: every input to
  // `accessRefused` comes from a resolved account payload, so it cannot be true
  // while `isLoading` is.
  // A present but malformed access block is not the older-server case. The
  // server may still be switched, so mounting children here could fetch target
  // data under owner controls. Offer only the actor-scoped way out.
  if (accessRefused) {
    return (
      <div
        data-slot="invalid-record-access-refusal"
        className="flex min-h-dvh flex-col"
      >
        <MaintainershipBanner />
        <main className="mx-auto w-full max-w-screen-xl px-4 py-10 md:px-6">
          <SharedRecordUnavailable />
        </main>
      </div>
    );
  }

  // Every protected route waits for `/api/auth/me`, not only Settings and
  // Admin. The payload resolves the active record as well as identity, so a
  // child mounted before it could issue an actor-scoped read before the shell
  // knows that a switched record must be refused or scoped differently.
  if (
    isLoading ||
    recordSessionTransition.phase !== "ready" ||
    recordSessionPending
  ) {
    return <RecordScopeHydrationGate label={t("nav.loadingScreen")} />;
  }

  // Auth RESOLVED as unauthenticated — hold a spinner while the
  // redirect effect above replaces the route with /auth/login.
  if (!isLoading && !isAuthenticated) {
    return (
      <div className="flex h-dvh items-center justify-center" role="status">
        <Loader2 className="text-primary h-6 w-6 animate-spin motion-reduce:animate-none" />
        <span className="sr-only">{t("nav.loadingScreen")}</span>
      </div>
    );
  }

  // Onboarding page — minimal shell, no sidebar/nav
  if (isOnboardingPage) {
    return (
      <>
        {showUnlockNotifier && user?.id ? (
          <AchievementUnlockNotifier userId={user.id} />
        ) : null}
        <div className="shell-safe-area flex min-h-dvh flex-col">
          <MaintainershipBanner />
          {/* The setup frame is the whole page: one column with its own
              gutters, its action row held at the bottom on a phone. */}
          <div className="flex flex-1 flex-col">{children}</div>
        </div>
      </>
    );
  }

  // Authenticated — full app shell.
  //
  // v1.4.34 — the Coach launch provider lives here (not inside
  // `app/insights/layout.tsx` anymore) so every authenticated route can
  // call `askCoach()` from the same context. Pre-hoist the drawer was
  // only reachable from `/insights/**`; the dashboard hero CTA now opens
  // it without a route hop. `<LayoutCoachMount>` consumes the same
  // context to render the drawer once at the shell level.
  //
  // v1.16.8 — `<LayoutCoachFab>` joins the shell too: the floating
  // Coach launcher renders once here for every authenticated route
  // (it hides itself on `/coach` and carries the unread-nudge
  // dot). The routed insights layout no longer mounts it.
  return (
    <CoachLaunchProvider>
      {showUnlockNotifier && user?.id ? (
        <AchievementUnlockNotifier userId={user.id} />
      ) : null}
      {/*
        Keyboard-only skip link. The non-focused state has both
        `pointer-events-none` (so a mouse click in the top-left corner
        passes through to the logo behind it) AND `-translate-y-full`
        (so even an accidental tap with stylus / touch can't activate
        it). Focus restores both — the element jumps back into the
        viewport and becomes clickable.
      */}
      <nav aria-label={t("nav.skipToContent")}>
        <a
          href="#main-content"
          className="bg-primary text-primary-foreground pointer-events-none fixed top-2 left-2 z-[100] -translate-y-full rounded-md px-4 py-2 text-sm font-medium opacity-0 transition-transform focus:pointer-events-auto focus:translate-y-0 focus:opacity-100"
        >
          {t("nav.skipToContent")}
        </a>
      </nav>
      {/*
        The banner stack is PAGE-level, above the sidebar/content row, and that
        placement is the whole point rather than a detail of the markup. A
        banner is a strip about the whole window — the connection is down, this
        is somebody else's record, this instance saves nothing — and none of
        those statements is about the content column.

        Inside the column, which is where they lived until v1.36.x, each one
        pushed the top bar down while the sidebar's logo band stayed at the
        top. Both bands read `SHELL_HEADER_BAND` so they are the same height
        with the same border, and the line they draw together still broke: with
        the French maintainership strip up, the two borders sat 66.5px apart at
        768px and 61px apart at 1280px, and the full three-banner stack put them
        184.5px apart. Above the row, every banner displaces both bands by the
        same amount and the seam cannot come apart however many paint.

        The stack comes OUT of the viewport budget rather than being added on
        top of it: the outer wrapper owns the `h-dvh`, the row below takes what
        the banners leave (`min-h-0 flex-1`), and `<main>` stays the one
        vertical scroller. Measured in `e2e/chrome-header-seam-banners.spec.ts`
        at both breakpoints.
      */}
      {/*
        The installed app draws under the status bar and beside the notch
        (`viewport-fit=cover` + `black-translucent`), so the shell takes the
        insets once, here, for everything inside it: the banner stack, the
        top bar, the sidebar's logo band and any docked side panel all start
        below the status bar together, and the seam between the top bar and
        the logo band cannot come apart over an inset only one of them
        reserved. The bands used to pad themselves inside their 4rem
        (border-box), which on a phone with a 59 px inset left the top bar
        five pixels of content box and pushed the logo and the account menu
        across its bottom border. `shell-safe-area` paints the strip behind
        the status bar in the chrome colour (globals.css). The bottom inset
        stays with the bottom nav, `<main>` and the rail, which own that edge.

        The shell takes the window's edges rather than `h-dvh`, and the
        document under it neither scrolls nor bounces: `SHELL_ROOT_CLASS` in
        `shell-metrics.ts` says why.
      */}
      <div data-slot="app-shell" className={SHELL_ROOT_CLASS}>
        {/*
          v1.4.43 — `<OfflineBanner>` paints only when
          `navigator.onLine === false`. Sits above the maintainership
          banner + top bar so the connection-status hint is always
          the first chrome line a user sees in the offline branch.
        */}
        <OfflineBanner />
        {/* v1.36.0 — whose record is open. Sits directly under the
            connection strip and above everything else: a person who has
            forgotten they are switched is about to write a reading into
            somebody else's record, and no other line of chrome is worth
            seeing first. Renders nothing when the session is in its own
            account, which is every session that has never used sharing. */}
        <SharedRecordBanner />
        {/* Demo instances surface a persistent "changes are not saved"
            strip: the proxy blocks every mutation, and without the banner
            that only surfaced as a raw API error after a form was filled. */}
        {demoMode ? <DemoBanner /> : null}
        <MfaEnrollmentBanner />
        <MaintainershipBanner />
        <div className="shell-desktop:flex-row flex min-h-0 flex-1 flex-col">
          <SidebarNav />
          {/* `min-w-0` lets the content column shrink below its children's
              intrinsic min width (e.g. the measurements table); without it
              the column widens past the viewport next to the sidebar and
              the whole page gains a horizontal scrollbar. Wide children
              scroll inside their own `overflow-x-auto` containers. */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <TopBar />
            <main
              id="main-content"
              // `scrollbar-gutter: stable` keeps the scroll viewport's content
              // box a fixed width whether or not the vertical scrollbar is
              // painted. Without it a route / sub-tab whose body overflows
              // (e.g. the admin "Insights Quality" section) shows the bar and
              // narrows the content box, while a shorter one (e.g.
              // "Integrations") hides it and widens the box — the `mx-auto`
              // wrapper then recentres and the whole column, including the
              // admin/settings sidebar, shifts a few px sideways on every
              // toggle. Reserving the gutter holds the layout still.
              //
              // `relative` makes this element the containing block for every
              // absolutely-positioned descendant that has no nearer positioned
              // ancestor. Without it those boxes resolve against the INITIAL
              // containing block, which lives outside the scroll container, so
              // `overflow-y-auto` never clips them: their static position sits
              // wherever the flow put them and extends the DOCUMENT's
              // scrollable overflow instead, painting a second vertical scroll
              // surface beside `<main>` (ui-standards.md §9 one-scroll-floor).
              // The class is not hypothetical and not confined to app code. A
              // Radix `<Switch>` outside a `<form>` renders a hidden
              // `position:absolute` bubble input on the first pass and drops it
              // only once the button ref resolves, so every route carrying a
              // switch below the fold (/settings/modules is the long one) grew
              // a full-height document scrollbar for the entire pre-hydration
              // window. Anchoring the scroll container closes the escape route
              // for all of them at once instead of asking each new
              // absolutely-positioned child to remember its own wrapper.
              className={cn(
                MAIN_SCROLL_CLASS,
                fullBleed ? "flex flex-col" : "[scrollbar-gutter:stable]",
              )}
            >
              <MainContentFrame fullBleed={fullBleed} pathname={pathname}>
                {outsideSharedRecord ? (
                  <SharedRecordUnavailable />
                ) : (
                  <ModulePageGate>{children}</ModulePageGate>
                )}
              </MainContentFrame>
            </main>
          </div>
          {/* A page's side panel (the Coach's docked conversations) is a
              column of this row, beside the top bar and `<main>`: it runs
              the row's full height, from the top of the window to the
              bottom, and the top bar ends at its left edge. Empty and out of
              the row on every other page. */}
          <ShellSidePanelOutlet className="flex min-h-0 shrink-0 empty:hidden" />
          {/* The docked panels' strips, right of the panels: one per panel,
              always shown from 1280 px (`shell-dock.tsx`). */}
          <ShellStripOutlet className="flex min-h-0 shrink-0 empty:hidden" />
          <BottomNav />
        </div>
      </div>
      {/*
        The three mounts below hang off the shell rather than off a route, so
        they paint on every page the shell serves — including the unavailable
        panel, which exists to say a page is not part of what was shared. All
        three are owner-only surfaces, and all three are gated on
        `!inSharedRecord` for the same reason: Insights and the Coach were
        deliberately kept out of what sharing covers (`nav-model.ts` — the
        owner's consent for server-managed LLM egress is theirs, not
        transferable), and the tour walks an account through modules a delegate
        does not administer. Every route behind them resolves `requireAuth()`
        and refuses under a switch, so leaving them mounted offered a delegate
        a door onto seven modules that answer 403 — chat, conversation delete
        and rename, attachments, feedback, adopt, suggested actions, and a
        `POST /api/insights/coach/seen` fired by merely opening the drawer.

        Absent, not disabled: a greyed-out launcher would still say "this
        exists and does not work for you", and what is true is that it is not
        part of what this person was given.
      */}
      {!inSharedRecord && <LayoutCoachMount />}
      {/* v1.42 — the day layer: `?day=` opens one day over whichever page
          is open (docked beside it from 1280 px, a sheet below that). It
          reads the record the shell resolved, shared or one's own; the day
          route decides per section what that grant may see. */}
      <DayLayerMount />
      {/* v1.18.6 — the module-tour launcher lives at the shell level so its
          overlay survives the cross-page `router.push`es the tour makes. It
          self-gates: it only auto-opens on the dashboard for a user who has
          not finished/dismissed the tour, and otherwise renders null. Stays
          out of demo mode (the tour PATCHes `/api/onboarding/tour`, which the
          proxy blocks for demo visitors). */}
      {!demoMode && !inSharedRecord && <TourLauncher />}
      {/* v1.16.13 — the Coach FAB stays hidden in demo mode. Its send hits
          `/api/insights/chat`, which is not in the proxy's
          `DEMO_MUTATION_ALLOWLIST`, so a demo visitor who tapped it and sent
          got a raw 403. Demo is read-only by design; the FAB has no job
          here, so it's mounted only outside demo mode. */}
      {!demoMode && !inSharedRecord && <LayoutCoachFab />}
      {/* v1.42 — the keyboard shortcuts (`g d`, `n`, `?` …) and their list.
          Mounted here and only here, so they never run on the sign-in pages
          or in the setup flow, which return above. */}
      <GlobalShortcuts />
      {/* v1.42 — the command palette (Cmd/Ctrl+K, the top-bar search). Its
          code loads on first use. */}
      <CommandPaletteMount />
    </CoachLaunchProvider>
  );
}

/**
 * The content frame inside `<main>`.
 *
 * Every page shares one `max-w-screen-xl` (1280 px) frame, so dashboard,
 * settings and admin hold the same content width and a route switch does not
 * shift the content sideways. A wide page (`pageWidth`) grows past it on large
 * windows.
 *
 * The bottom padding clears the floating Coach button in either shell
 * (`MAIN_CONTENT_WRAPPER_CLASS`, `--floating-action-clearance` in
 * globals.css). A full-bleed page drops the frame and its padding.
 */
function MainContentFrame({
  fullBleed,
  pathname,
  children,
}: {
  fullBleed: boolean;
  pathname: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-slot="main-content-wrapper"
      data-full-bleed={fullBleed ? "true" : undefined}
      data-page-width={fullBleed ? undefined : pageWidth(pathname)}
      className={
        fullBleed ? "flex min-h-0 flex-1 flex-col" : MAIN_CONTENT_WRAPPER_CLASS
      }
    >
      {children}
    </div>
  );
}
