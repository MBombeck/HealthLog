/**
 * Shared scroll-floor for the two-column sub-shells (Settings, Admin).
 *
 * Scroll height is shell-owned (over-scroll class, #154 lineage): only
 * `AuthShell` owns the scroll container's height and bottom padding — the
 * `<main>` clears the mobile bottom-nav and its wrapper clears the Coach FAB.
 * A sub-shell must NEVER re-declare a bottom gutter (`pb-*`) or a viewport
 * reserve (`min-h-[calc(100dvh-…)]`) on its own content column: a nested
 * reserve stacks on the shell budget and scrolls past the last card.
 *
 * The one sanctioned reserve is this loading-jump floor, applied to the
 * sub-shell GRID (not to a column): it keeps the page height stable while a
 * freshly-navigated section is still fetching, without over-shooting the
 * viewport on a short section. The `<main>`/cards column is the grid's `1fr`
 * row, so it stretches to fill exactly and never over-scrolls.
 *
 * Both sub-shells derive the floor from THIS single constant so the two can
 * never drift — Admin previously carried a stale, all-breakpoint
 * `min-h-[calc(100dvh-12rem)]` column reserve that this de-duplication retires.
 *
 * Budget: top bar 4rem + the AuthShell wrapper's `pt-6` (1.5rem) + its bottom
 * padding, `--floating-action-clearance` (globals.css), which already differs
 * between the phone and the desktop shell. It follows that token, so it
 * retunes itself when the floating button's spacing changes. (Latent
 * follow-up: this constant assumes zero banners above `<main>`;
 * a locale/offline/demo banner or an iOS PWA safe-area inset makes it
 * over-reserve. A fully self-accounting `min-h-full` chain would need the
 * AuthShell content wrapper to pass a definite height through, which is out of
 * scope for the shell-only over-scroll fix.)
 */
export const SUB_SHELL_GRID_FLOOR =
  "md:min-h-[calc(100dvh-5.5rem-var(--floating-action-clearance))]";

/**
 * The authenticated shell's outer box. It takes the window's edges
 * (`absolute inset-0` against the initial containing block) rather than
 * `h-dvh`, and the top and side safe-area insets (`shell-safe-area`,
 * globals.css); the bottom inset belongs to whatever owns the bottom edge in
 * each shell.
 *
 * Not a viewport unit: `h-dvh` is the browser's idea of the visible height,
 * and on iPadOS Safari that idea and the area it lays out disagree after a
 * rotation and under the floating toolbars. A short value left a strip of
 * page colour under the shell with the last card cut off above it; a tall one
 * made the document scroll by the difference, and that document scroll took
 * the swipes meant for `<main>`. The initial containing block is the layout
 * itself, recomputed with every rotation and resize, and the document never
 * scrolls (`data-scroll="shell"`, `document-scroll-mode.ts`), so the box
 * cannot drift from the window either.
 *
 * Not `fixed`: a fixed box gets a compositing layer of its own, which
 * re-rasterised the text of every page (the antialiasing moved on every
 * screen), and forms a stacking context that would trap the bottom bar's
 * z-index under the Coach button and the toasts.
 */
export const SHELL_ROOT_CLASS =
  "shell-safe-area absolute inset-0 flex flex-col";

/**
 * `<main>`, the shell's one vertical scroller. It clears the bottom chrome,
 * `--chrome-bottom` (globals.css): in the phone shell the bottom nav and the
 * home indicator, in the desktop shell the home indicator of an installed
 * app on a tablet alone (zero in a browser tab), so the last line never sits
 * under either. The scroll padding keeps a control the keyboard moves to above
 * the bar and the floating button too (WCAG 2.4.11).
 */
export const MAIN_SCROLL_CLASS =
  "relative flex-1 overflow-y-auto pb-(--chrome-bottom) scroll-pb-(--floating-action-top)";

/**
 * The page frame: the one centred, padded container every non-full-bleed page
 * renders in. Its bottom padding, `--floating-action-clearance`, sits on top
 * of `<main>`'s `--chrome-bottom` and lets the last line scroll clear of the
 * floating Coach button in either shell.
 *
 * Its width has one variant, `data-page-width="wide"` (`pageWidth` in
 * `full-bleed.ts`): from a 1600 px viewport such a frame grows with the
 * window up to 2200 px. Below 1600 px it is the standard frame.
 */
export const MAIN_CONTENT_WRAPPER_CLASS =
  "mx-auto max-w-screen-xl px-4 pt-6 pb-(--floating-action-clearance) md:px-6 min-[1600px]:data-[page-width=wide]:max-w-[2200px]";

/**
 * The app-chrome header band: one 4rem strip whose bottom border draws the
 * single horizontal line across the top of the app.
 *
 * Two elements paint that line. The top bar (`top-bar.tsx`) draws it over the
 * content column, the sidebar logo band (`sidebar-nav.tsx`) draws it over the
 * rail, and the two live in different columns of the shell flex row, so
 * nothing in the layout makes them agree. Each used to declare `h-16` on its
 * own, and the two lines still landed a pixel apart: every box in the app is
 * `border-box`, so `h-16 border-b` on ONE element puts the line inside the
 * 4rem (63 to 64 px) while `h-16` on a child of a `border-b` wrapper puts it
 * after the 4rem (64 to 65 px). Same number, different line.
 *
 * The height and the border therefore travel together, from here. The element
 * that carries this class IS the band; neither call site restates a height,
 * and anything nested inside stretches with `h-full`.
 *
 * Border COLOUR stays per-surface (`border-border` on the top bar,
 * `border-sidebar-border` on the rail): the two chrome surfaces are tinted
 * apart by design and only the geometry has to match.
 *
 * Guards: `chrome-header-seam.test.tsx` asserts both elements render this
 * exact class and declare no height of their own;
 * `e2e/chrome-header-seam.spec.ts` measures the two painted borders at four
 * widths in both the expanded and the collapsed rail.
 */
export const SHELL_HEADER_BAND = "h-16 border-b";

/**
 * The rail's account band, the bottom counterpart of its logo band: the same
 * height, the border on the other side, the avatar centred in it. Padded on
 * its own (`p-3`, `p-2` on short windows) it came out 61 to 69 px tall with
 * 18 px above the avatar and more below, and its divider sat at no height
 * the logo band shares. The home-indicator inset stays under the band (the
 * rail's `pb-(--safe-area-bottom)`), so the band itself never shifts.
 */
export const RAIL_ACCOUNT_BAND = "h-16 shrink-0 border-t";

/**
 * How a side panel opens and closes: its box runs its width and clips, its
 * content keeps the layout it has when open. Nothing inside may lay out
 * against the moving width: no label wraps, no icon is centred in it.
 * Shared by the rail and the docked panels (`DOCK_SLIDE`, shell-dock.tsx).
 */
export const PANEL_SLIDE =
  "shrink-0 overflow-hidden transition-[width] duration-200 motion-reduce:transition-none";

/**
 * Padding inside the rail that differs open and folded, moved in step with
 * `PANEL_SLIDE`. A row's own padding grows by what its list gives up, so the
 * icon between them stands still.
 */
export const RAIL_PADDING_SLIDE =
  "transition-[padding] duration-200 motion-reduce:transition-none";

/**
 * The rail's width, collapsed (4rem) and expanded (16rem), plus the window's
 * left inset. The rail runs to the window's left edge and takes that inset as
 * padding inside its own background (`pl-(--safe-area-left)` on the
 * `<aside>`), so its content keeps the 4rem / 16rem it was laid out for and
 * stays clear of the inset. The shell leaves the left side to the rail
 * (`.shell-safe-area`, globals.css): an iPad in a Safari tab laid the shell
 * out 10 px in from the left, and that strip showed the page colour beside
 * the rail. Zero inset: exactly `w-16` / `w-64`.
 */
export const RAIL_WIDTH_COLLAPSED = "w-[calc(4rem+var(--safe-area-left))]";
export const RAIL_WIDTH_EXPANDED = "w-[calc(16rem+var(--safe-area-left))]";

/**
 * A strip across the whole window (the banners) runs back out over the side
 * insets the shell pads by, and keeps its text clear of the notch.
 */
export const SHELL_STRIP_BLEED =
  "-mr-(--safe-area-right) -ml-(--safe-area-left) pr-[calc(1rem+var(--safe-area-right))] pl-[calc(1rem+var(--safe-area-left))]";

/**
 * A rail band that draws a border across the rail (the logo band, the footer
 * group's scroll edge, the account band) reaches back over the left inset, so
 * its line runs to the window's edge like the top bar's does, and adds the
 * inset to its own left padding, so its content stays where it was.
 */
const RAIL_BAND_BLEED = "-ml-(--safe-area-left)";

/**
 * The logo band's and the footer group's horizontal padding, inset included.
 *
 * The logo, the icons and the avatar share one axis, 2rem from the rail's
 * edge, which is the middle of the folded rail. So they stand where they are
 * when it folds, and the logo band needs no second value.
 */
export const RAIL_BAND_INSET = {
  header: `${RAIL_BAND_BLEED} pr-3 pl-[calc(1.25rem+var(--safe-area-left))]`,
  footer: {
    collapsed: `${RAIL_BAND_BLEED} ${RAIL_PADDING_SLIDE} pr-1.5 pl-[calc(0.375rem+var(--safe-area-left))]`,
    expanded: `${RAIL_BAND_BLEED} ${RAIL_PADDING_SLIDE} pr-3 pl-[calc(0.75rem+var(--safe-area-left))]`,
  },
} as const;

/** The account band: the 2rem avatar on the axis of the icons above it. */
export const RAIL_ACCOUNT_BAND_CLASS = `${RAIL_ACCOUNT_BAND} ${RAIL_BAND_BLEED} border-sidebar-border relative flex items-center gap-3 pr-3 pl-[calc(1rem+var(--safe-area-left))]`;
