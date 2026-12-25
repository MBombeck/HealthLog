/**
 * Dashboard widget layout — persisted in User.dashboardWidgetsJson.
 *
 * Single source of truth for which widgets show on /, what order, and
 * what the default layout is for new users. Null / missing = default.
 */
import {
  HERO_ITEM_KINDS,
  isHeroItemKind,
  type HeroItemKind,
} from "@/lib/daily/priority-item";
import {
  coerceChartOverlayPrefsMap,
  isComparisonBaseline,
  type ChartOverlayPrefsMap,
  type ComparisonBaseline,
} from "@/lib/dashboard/chart-overlay-prefs";
import {
  HERO_RINGS_VERSION,
  chosenHeroRings,
  heroRingLayout,
} from "@/lib/dashboard/hero-rings";

/**
 * Every widget the dashboard layout knows about. The order of
 * entries here is irrelevant — `DEFAULT_DASHBOARD_LAYOUT.widgets[].order`
 * is the visual order. This array is exported so the API Zod
 * `widgetIdEnum` (in `src/app/api/dashboard/widgets/route.ts`) can be
 * built from a single source of truth — v1.4.16 Fix A5 root cause was
 * the enum drifting away from the default-layout list, which silently
 * 422'd every save.
 */
export const DASHBOARD_WIDGET_IDS = [
  "weight",
  "bp",
  "pulse",
  "bodyFat",
  "mood",
  "medications",
  "sleep",
  "steps",
  "glucose",
  "totalBodyWater",
  "boneMass",
  // v1.28.52 — muscle mass joins the body-composition strip tiles
  // (totalBodyWater / boneMass). Maps 1:1 to the MUSCLE_MASS
  // MeasurementType the server already stores; self-gates on data.
  "muscleMass",
  "bpInTarget",
  "oxygenSaturation",
  // v1.28.52 — HRV + respiratory rate graduate from the iOS-only
  // catalogue to first-class web-writable widgets with a strip tile.
  // Each maps 1:1 to a MeasurementType the server already surfaces via
  // the summaries slice; both self-gate on having a sample.
  "hrv",
  "respiratoryRate",
  "achievements",
  // v1.4.25 — VO2 max trend tile (secondary-metric pattern). The
  // strip tile is on by default and self-gates on having any VO2_MAX
  // sample, so accounts that sync cardio fitness see it without enabling
  // it in Settings → Dashboard, while empty accounts get a clean tile
  // strip. Only the tile-strip surface; the chart row lives on the
  // /insights/cardio-fitness sub-page.
  "vo2Max",
  // v1.4.32 — "Recent workouts" tile. Surfaces the three most-recent
  // canonical workouts; self-gates on at least one row. Default-on
  // (`visible: true`) because the maintainer wants new accounts to
  // see the surface even when empty so the Apple-Health onboarding
  // cue is discoverable from the dashboard rather than hidden
  // behind Settings.
  "recentWorkouts",
  // v1.11.2 — the v1.10 additive HealthKit signals become pinnable.
  // Each maps 1:1 to a MeasurementType the server already stores;
  // default-invisible so existing dashboards stay unchanged until the
  // user opts in via Settings → Dashboard.
  "cardioRecovery",
  "sixMinuteWalk",
  "stairAscentSpeed",
  "stairDescentSpeed",
  "breathingDisturbances",
  "wristTemperature",
  "falls",
  "walkingSteadiness",
  // v1.18.2 — Vorsorge (preventive-care reminders) becomes a first-class
  // dashboard widget, exactly like `medications`: a chart-row summary card
  // (no strip tile). Default-off so existing dashboards are unchanged; the
  // user opts in via Settings → Dashboard. Always-on data surface (no
  // toggleable module gate), so it behaves as a core opt-in tile.
  "vorsorge",
  // v1.29 — fluid intake (drinking water). Nutrients-store-backed (see
  // `NUTRIENT_WATER` in the dashboard snapshot), gated on the `nutrients`
  // module; self-gates on data like the v1.28.52 strip tiles.
  "waterIntake",
  "energyIntake",
] as const;

export type DashboardWidgetId = (typeof DASHBOARD_WIDGET_IDS)[number];

/**
 * v1.11.2 — widget ids that are WRITABLE (members of
 * `DASHBOARD_WIDGET_IDS`, so the iOS pin PUT validates them) but have NO
 * web render path: `src/app/page.tsx` renders strip tiles via hardcoded
 * per-id blocks and never iterates an id→component map, so these ids draw
 * nothing on the web dashboard. They are surfaced and pinned by the native
 * iOS client only.
 *
 * They MUST stay in `DASHBOARD_WIDGET_IDS` (the iOS v0.14 Home-pin request
 * needs the widgets PUT enum to accept them), but the web Settings →
 * Dashboard list filters them out (see `dashboard-layout-section.tsx`) so a
 * web user is never offered a toggle that silently does nothing on web.
 *
 * The 11 `DASHBOARD_IOS_ONLY_WIDGET_IDS` below are a separate concern: those
 * are NOT writable (not in `DASHBOARD_WIDGET_IDS`) so they never reached the
 * web Settings list in the first place. This set is specifically the
 * writable-but-not-web-rendered ids that B5 introduced.
 */
export const IOS_PIN_ONLY_WIDGET_IDS = [
  "cardioRecovery",
  "sixMinuteWalk",
  "stairAscentSpeed",
  "stairDescentSpeed",
  "breathingDisturbances",
  // v1.28.52 — `wristTemperature` graduated to a web-rendered strip tile,
  // so it is no longer pin-only (the Settings list now offers its toggle).
  "falls",
  "walkingSteadiness",
] as const satisfies readonly DashboardWidgetId[];

/**
 * v1.7.0 — iOS-only widget ids the native client materialises in its
 * own default layout but the server PUT enum does NOT yet accept. These
 * are the HK-completeness tiles the iOS app added in its v0.5.2 / v0.7.0
 * sweeps (`DashboardWidgetLayout.swift`); each maps 1:1 to a HealthLog
 * `MeasurementType` the server already stores.
 *
 * They are deliberately kept OUT of `DASHBOARD_WIDGET_IDS` so the
 * widgets PUT route's Zod enum + the on-read resolver are unchanged —
 * widening the writable enum is a separate decision. This constant
 * exists only so the dashboard snapshot can publish the full 27-id
 * catalogue (`DASHBOARD_WIDGET_CATALOGUE_IDS`) the iOS cold-launch seed
 * needs, letting the layout round-trip in one key without a second
 * round-trip.
 */
export const DASHBOARD_IOS_ONLY_WIDGET_IDS = [
  "restingHeartRate",
  // v1.28.52 — `hrv` + `respiratoryRate` graduated to web-writable widgets
  // (now members of DASHBOARD_WIDGET_IDS), so they leave the iOS-only set to
  // avoid double-booking the catalogue.
  "walkingSpeed",
  "walkingAsymmetry",
  "walkingStepLength",
  "bmi",
  "bodyTemperature",
  "walkingDoubleSupport",
  "audioExposureEnvironment",
  "audioExposureHeadphone",
  // The four clinical signals the v1.25 sub-pages already chart
  // (`/insights/grip-strength`, `/insights/pain`, `/insights/waist`,
  // `/insights/waist-to-height`). The native client offers a dashboard tile
  // for each; before they joined the catalogue the widgets PUT dropped them
  // through the unknown-id filter, so every native layout save silently lost
  // the user's placement of those four tiles.
  //
  // They live here rather than in `DASHBOARD_WIDGET_IDS` because the web
  // dashboard has no render path for them — the chart lives on the insights
  // sub-page, not on the Startseite. That keeps them out of the web Settings
  // list (built from `DASHBOARD_WIDGET_IDS`) while the PUT enum, the on-read
  // resolver, and the snapshot catalogue all accept and retain them.
  //
  // `painNRS` matches the id the native client sends. The sibling
  // chart-overlay slot spells it `painNrs` (see `CHART_OVERLAY_KEYS`); the
  // two namespaces are independent and neither is derived from the other, so
  // the casing difference is deliberate rather than a typo.
  "gripStrength",
  "painNRS",
  "waistCircumference",
  "waistToHeight",
] as const;

/**
 * v1.7.0 — full widget-id catalogue: the 16 server-known ids plus the
 * 11 iOS-only ids = 27 distinct ids. This is the authoritative set the
 * iOS client expects in the snapshot's catalogue block so a cold-launch
 * first-paint can seed every tile without a second round-trip. Pure
 * superset of `DASHBOARD_WIDGET_IDS`; never used to gate the writable
 * PUT enum.
 */
export const DASHBOARD_WIDGET_CATALOGUE_IDS = [
  ...DASHBOARD_WIDGET_IDS,
  ...DASHBOARD_IOS_ONLY_WIDGET_IDS,
] as const;

export type DashboardWidgetCatalogueId =
  (typeof DASHBOARD_WIDGET_CATALOGUE_IDS)[number];

export interface DashboardWidgetConfig {
  // v1.7.0 — widened to the full 27-id catalogue so iOS-only ids
  // round-trip through the stored layout. The web render path only
  // looks up its own 16 ids; the other 11 ride along untouched.
  id: DashboardWidgetCatalogueId;
  /**
   * Whether the widget shows up in the *charts* row (the lower section
   * of the dashboard with the line graphs). The legacy single-toggle
   * field — kept on the wire for back-compat with users who saved a
   * layout pre-v1.4.15.
   */
  visible: boolean;
  /**
   * v1.4.15 — independent visibility for the *strip tile* (the
   * upper row of trend cards). When omitted, the resolver mirrors
   * `visible` so existing saved layouts keep their previous behaviour
   * (one toggle controls both surfaces). When set explicitly the user
   * can show the chart but hide the tile, or show the tile but hide
   * the chart, which is what the maintainer asked for in the v1.4.15 follow-up
   * (memory `feedback_dashboard_top_tiles_selectable.md`).
   */
  tileVisible?: boolean;
  order: number;
  /**
   * Deprecated since 1.51 and never stored: the tiles follow the saved order
   * alone. Dropped on the way in; it never switches a tile on or off.
   * Removed in 1.53 at the earliest.
   */
  pinned?: boolean;
}

/**
 * Whether a widget's tile is switched on: `tileVisible`, or `visible` for a
 * legacy entry without it.
 */
export function tileOn(w: {
  visible: boolean;
  tileVisible?: boolean;
}): boolean {
  return typeof w.tileVisible === "boolean" ? w.tileVisible : w.visible;
}

/**
 * v1.27.7 — selectable hero score rings. The closed id set the hero's
 * ring row can render next to the health score:
 *
 *   - `READINESS` / `RECOVERY_SCORE` / `SLEEP_SCORE` resolve through the
 *     derived registry's engines (module-gated like the derived routes);
 *   - `MED_COMPLIANCE` is TODAY's dose progress (taken of scheduled) from
 *     the snapshot's own `medsToday` block — the ring that absorbs the
 *     retired hero dose row's information role. The v1.27.7 first cut put
 *     the pooled 7-day adherence percentage here; it has been today's
 *     progress since v1.27.8. Resolution lives in
 *     `@/lib/dashboard/score-rings`.
 *
 * `CYCLE` (1.51) is today's place in the cycle, the cycle module's ring;
 * it is a start-page ring only and never resolves into the snapshot's
 * `scoreRings` (an app built before it does not know it).
 *
 * The preference piggy-backs on the layout blob. Since 1.51 the person
 * chooses any number of rings, at least one, in their own order
 * (`dashboard/hero-rings.ts`).
 */
export const SCORE_RING_IDS = [
  "READINESS",
  "RECOVERY_SCORE",
  "SLEEP_SCORE",
  "MED_COMPLIANCE",
  "CYCLE",
] as const;
export type ScoreRingId = (typeof SCORE_RING_IDS)[number];

/** Every score ring may be chosen; the cap is the set itself. */
export const MAX_SELECTED_SCORE_RINGS = SCORE_RING_IDS.length;

export const DEFAULT_SELECTED_SCORE_RINGS: ScoreRingId[] = [
  "SLEEP_SCORE",
  "READINESS",
];

/**
 * v1.27.27 — hero ring ORDER. `HERO_RING_IDS` is the health-score id plus
 * the selectable score rings; `HeroRingId` is the union the persisted order
 * carries. Since 1.51 the Health score is a ring like the others: in the
 * order when chosen, absent when not.
 */
export const HEALTH_SCORE_RING_ID = "HEALTH_SCORE" as const;
export const HERO_RING_IDS = [HEALTH_SCORE_RING_ID, ...SCORE_RING_IDS] as const;
export type HeroRingId = (typeof HERO_RING_IDS)[number];

/** The order may hold every ring once. */
export const MAX_HERO_RING_ORDER = HERO_RING_IDS.length;

/** Default hero ring order: Health score, sleep score, readiness. */
export const DEFAULT_HERO_RING_ORDER: HeroRingId[] = [
  HEALTH_SCORE_RING_ID,
  ...DEFAULT_SELECTED_SCORE_RINGS,
];

function isHeroRingId(value: unknown): value is HeroRingId {
  return (
    typeof value === "string" &&
    (HERO_RING_IDS as readonly string[]).includes(value)
  );
}

function isScoreRingId(value: unknown): value is ScoreRingId {
  return (
    typeof value === "string" &&
    (SCORE_RING_IDS as readonly string[]).includes(value)
  );
}

/**
 * Coerce the persisted `selectedScoreRings` field: unknown ids drop,
 * duplicates collapse (first occurrence wins). A non-array (missing field,
 * legacy blob, malformed client) is null: no stated selection.
 */
function coerceSelectedScoreRings(value: unknown): ScoreRingId[] | null {
  if (!Array.isArray(value)) return null;
  const out: ScoreRingId[] = [];
  for (const entry of value) {
    if (isScoreRingId(entry) && !out.includes(entry)) out.push(entry);
  }
  return out;
}

/**
 * Reconcile the stored order and selection into the chosen rings, in order:
 *
 *   - no stored order → the Health score, then the selection (the default
 *     selection when there is none either);
 *   - a stored order keeps its known, distinct rings, a score ring only
 *     while the selection holds it (a client that dropped a ring from the
 *     selection alone has dropped it), and gains at its end a selected ring
 *     it lacks (a client that added a ring to the selection alone);
 *   - the result goes through `chosenHeroRings` (none → the default, the
 *     untouched 1.50 default filled to three).
 */
export function resolveChosenHeroRings(
  selected: unknown,
  order: unknown,
): HeroRingId[] {
  const selection = coerceSelectedScoreRings(selected);
  if (!Array.isArray(order)) {
    return chosenHeroRings([
      HEALTH_SCORE_RING_ID,
      ...(selection ?? DEFAULT_SELECTED_SCORE_RINGS),
    ]);
  }
  const out: HeroRingId[] = [];
  for (const entry of order) {
    if (!isHeroRingId(entry) || out.includes(entry)) continue;
    if (
      entry !== HEALTH_SCORE_RING_ID &&
      selection !== null &&
      !selection.includes(entry)
    ) {
      continue;
    }
    out.push(entry);
  }
  for (const id of selection ?? []) {
    if (!out.includes(id)) out.push(id);
  }
  return chosenHeroRings(out);
}

/**
 * Configurable hero primary content — what the dashboard hero card leads
 * with. `"score"` is the long-standing composition (health-score ring +
 * the day's read); `"reminders"` promotes the worth-a-look rail into the
 * hero slot. Closed two-value set, deliberately no further options.
 *
 * The preference piggy-backs on the layout blob like `comparisonBaseline`
 * (a UI affordance, no Prisma migration). The resolver drops unknown
 * values back to the default `"score"`; the serializer omits the default
 * so an untouched account's stored blob is unchanged.
 */
export const HERO_PRIMARY_CONTENTS = ["score", "reminders"] as const;
export type HeroPrimaryContent = (typeof HERO_PRIMARY_CONTENTS)[number];

export const DEFAULT_HERO_PRIMARY_CONTENT: HeroPrimaryContent = "score";

function coerceHeroPrimaryContent(value: unknown): HeroPrimaryContent {
  return typeof value === "string" &&
    (HERO_PRIMARY_CONTENTS as readonly string[]).includes(value)
    ? (value as HeroPrimaryContent)
    : DEFAULT_HERO_PRIMARY_CONTENT;
}

/**
 * Resolve the Today hero's item-kind visibility against the current closed
 * catalogue. Legacy or malformed values enable every current kind. Arrays are
 * explicit choices, including an empty array, and resolve in catalogue order.
 */
function coerceEnabledHeroItemKinds(value: unknown): HeroItemKind[] {
  if (!Array.isArray(value)) return [...HERO_ITEM_KINDS];
  const enabled = new Set<HeroItemKind>();
  for (const entry of value) {
    if (isHeroItemKind(entry)) enabled.add(entry);
  }
  return HERO_ITEM_KINDS.filter((kind) => enabled.has(kind));
}

export interface DashboardLayout {
  version: number;
  widgets: DashboardWidgetConfig[];
  /** v1.4.16 — see `COMPARISON_BASELINES` doc. */
  comparisonBaseline?: ComparisonBaseline;
  /** v1.4.18 — per-chart overlay-prefs (3 toggles per chart card). */
  chartOverlayPrefs?: ChartOverlayPrefsMap;
  /**
   * v1.27.7 — the chosen score rings other than the Health score (closed
   * `SCORE_RING_IDS` set, each once). See the doc on `SCORE_RING_IDS`; the
   * resolver dedupes and drops unknown ids.
   */
  selectedScoreRings?: ScoreRingId[];
  /**
   * v1.27.27 — the chosen rings in display order, the Health score among
   * them only when chosen (1.51). Defaults to `DEFAULT_HERO_RING_ORDER`;
   * the resolver reconciles it against the selection on every read
   * (`resolveChosenHeroRings`).
   */
  heroRingOrder?: HeroRingId[];
  /** 1.51: set on a save carrying `heroRingOrder` (`heroRingLayout`). */
  heroRingsVersion?: typeof HERO_RINGS_VERSION;
  /**
   * Item kinds allowed in the Today hero rail. Missing legacy data enables
   * every current kind; an explicit empty array keeps the rail off.
   */
  enabledHeroItemKinds?: HeroItemKind[];
  /**
   * Primary hero-card content: `"score"` (default — health-score ring plus
   * the day's read) or `"reminders"` (the worth-a-look rail promoted into
   * the hero slot). Optional and additive so clients that predate the
   * field round-trip the blob untouched; unknown values resolve to
   * `"score"`.
   */
  hero?: HeroPrimaryContent;
  /**
   * v1.42 — whether the dashboard shows its top card (the Today card above
   * the tiles) at all. Optional and additive: missing resolves to `true`,
   * and the serializer omits the default, so an untouched account's blob
   * stays as it was and clients that predate the field round-trip it
   * untouched. Deliberately not `heroVisible`: that name belonged to the
   * retired opt-in hero and old blobs may still carry it.
   */
  todayCardVisible?: boolean;
  /** The iPhone app's own "All values" switch; omitted while closed. */
  tilesExpanded?: boolean;
  /** The owner chose the tiles; unset, the default set shows (`default-tiles.ts`). */
  tilesCustomized?: boolean;
}

/**
 * How the widgets PUT treats each top-level layout field when the client
 * omits it.
 *
 * - `"replace"` — the field is the point of the request. A PUT that omits it
 *   is rejected by Zod (`version` is required) — the caller always has
 *   something to say about a `"replace"` field.
 * - `"preserve"` — the field is owned by a surface OTHER than the one making
 *   this request, so an omission means "I don't know about this", never
 *   "clear it". The route reads the stored layout and carries the existing
 *   value forward.
 *
 * The preserve set exists because clients legitimately do not know every
 * field. Chart overlays also write through their own endpoint. An omitted
 * field must therefore keep the stored choice instead of falling through to
 * a serializer default. `widgets` is preserved too so a partial client can
 * update one preference without resending a potentially stale widget list.
 *
 * `satisfies Record<keyof DashboardLayout, …>` is the load-bearing part.
 * Adding a field to `DashboardLayout` without adding it here is a TYPE error,
 * so the next field cannot repeat the `comparisonBaseline` mistake by
 * omission — somebody has to make the decision explicitly.
 */
export const LAYOUT_FIELD_MERGE_DISPOSITION = {
  version: "replace",
  widgets: "preserve",
  comparisonBaseline: "preserve",
  chartOverlayPrefs: "preserve",
  selectedScoreRings: "preserve",
  heroRingOrder: "preserve",
  heroRingsVersion: "preserve",
  enabledHeroItemKinds: "preserve",
  hero: "preserve",
  todayCardVisible: "preserve",
  tilesExpanded: "preserve",
  tilesCustomized: "preserve",
} as const satisfies Record<keyof DashboardLayout, "replace" | "preserve">;

/**
 * The top-level layout fields the widgets PUT carries forward from the stored
 * layout when the request omits them. Derived from
 * `LAYOUT_FIELD_MERGE_DISPOSITION` so the two can never drift.
 */
export const PRESERVED_LAYOUT_FIELDS = (
  Object.keys(LAYOUT_FIELD_MERGE_DISPOSITION) as Array<keyof DashboardLayout>
).filter(
  (field) => LAYOUT_FIELD_MERGE_DISPOSITION[field] === "preserve",
) as ReadonlyArray<keyof DashboardLayout>;

/**
 * True when the incoming layout omits at least one preserved field, i.e. the
 * route has to read the stored layout to merge. Lets the common full-layout
 * save from Settings skip the extra query.
 */
export function layoutNeedsPreserveRead(
  incoming: Partial<DashboardLayout>,
): boolean {
  return PRESERVED_LAYOUT_FIELDS.some((field) => incoming[field] === undefined);
}

/**
 * Carry every omitted preserved field forward from the stored layout.
 * Fields the client DID send win untouched; `"replace"` fields are never
 * consulted here. One stored-layout read covers all of them.
 */
export function mergePreservedLayoutFields(
  incoming: Partial<DashboardLayout>,
  existing: DashboardLayout,
): Partial<DashboardLayout> {
  const merged: Partial<DashboardLayout> = { ...incoming };
  for (const field of PRESERVED_LAYOUT_FIELDS) {
    if (merged[field] === undefined) {
      // Each key maps to its own value type; the loop is homogeneous over
      // `keyof DashboardLayout`, which TypeScript cannot express per-key.
      (merged as Record<string, unknown>)[field] = existing[field];
    }
  }
  return merged;
}

/**
 * The shape every GET / PUT `/api/dashboard/widgets` response returns.
 * `updatedAt` is the optional optimistic-concurrency token.
 */
export type DashboardLayoutWithToken = DashboardLayout & {
  updatedAt?: string;
  /**
   * Widget ids the server resolved as unavailable for this account — a
   * toggle that cannot do anything, which Settings must not offer. See
   * `unavailableWidgetIds`. Optional and additive: a client that ignores
   * it behaves exactly as before.
   */
  unavailableWidgetIds?: string[];
};

const DASHBOARD_LAYOUT_VERSION = 1;

/**
 * Default layout mirrors v1.1 behavior: core vitals always on, mood +
 * body-fat show if data exists (see dashboard page for the data-conditional
 * rendering). Ordering matches the visual order on / today.
 */
export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayout = {
  version: DASHBOARD_LAYOUT_VERSION,
  // The stored score-ring contracts remain available to snapshot and native
  // consumers even though the web layout settings do not edit them.
  selectedScoreRings: [...DEFAULT_SELECTED_SCORE_RINGS],
  heroRingOrder: [...DEFAULT_HERO_RING_ORDER],
  enabledHeroItemKinds: [...HERO_ITEM_KINDS],
  hero: DEFAULT_HERO_PRIMARY_CONTENT,
  todayCardVisible: true,
  tilesExpanded: false,
  widgets: [
    { id: "weight", visible: true, tileVisible: true, order: 0 },
    { id: "bp", visible: true, tileVisible: true, order: 1 },
    { id: "pulse", visible: true, tileVisible: true, order: 2 },
    // v1.28.52 — vitals strip cluster (HRV / SpO2 / respiratory rate /
    // wrist temperature) sits next to pulse. Each strip tile is on by
    // default (`tileVisible: true`) and self-gates on having a sample of
    // that MeasurementType (see the `showXTile` gates in page.tsx), so an
    // empty account still gets a clean dashboard. The chart row stays off
    // (`visible: false`) — those charts live on the /insights sub-pages.
    { id: "hrv", visible: false, tileVisible: true, order: 3 },
    { id: "oxygenSaturation", visible: false, tileVisible: true, order: 4 },
    { id: "respiratoryRate", visible: false, tileVisible: true, order: 5 },
    { id: "wristTemperature", visible: false, tileVisible: true, order: 6 },
    { id: "bodyFat", visible: true, tileVisible: true, order: 7 },
    // v1.28.52 — body-composition strip cluster (muscle mass / total body
    // water / bone mass) next to body fat. Same self-gating tile contract
    // as the vitals cluster above; charts live on the /insights sub-pages.
    { id: "muscleMass", visible: false, tileVisible: true, order: 8 },
    { id: "totalBodyWater", visible: false, tileVisible: true, order: 9 },
    { id: "boneMass", visible: false, tileVisible: true, order: 10 },
    { id: "mood", visible: true, tileVisible: true, order: 11 },
    { id: "bpInTarget", visible: true, tileVisible: true, order: 12 },
    { id: "medications", visible: true, tileVisible: true, order: 13 },
    // v1.20.0 — sleep / steps / glucose strip tiles default-on so accounts
    // that sync these signals discover them on / without hunting through
    // Settings → Dashboard. Each follows the VO2max precedent: the strip
    // tile is on (`tileVisible: true`) and self-gates on having data
    // (`hasSleep` / `hasSteps` / `showGlucoseCards` in page.tsx), so an
    // empty account still gets a clean dashboard. The chart row stays off
    // (`visible: false`) — those charts live on the /insights sub-pages.
    { id: "sleep", visible: false, tileVisible: true, order: 14 },
    { id: "steps", visible: false, tileVisible: true, order: 15 },
    { id: "glucose", visible: false, tileVisible: true, order: 16 },
    // v1.4.15 — recent-unlocks card (dashboard surface for the
    // gamification feature). Visible by default — the card is small,
    // self-gates on having any achievements (otherwise it shows a brief
    // "no achievements yet" + link), and maintainer-asked-for-it explicitly.
    // `tileVisible` is forced false because there is no tile surface
    // for this widget; only the chart-row card.
    { id: "achievements", visible: true, tileVisible: false, order: 17 },
    // v1.4.25 — VO2 max trend tile. The strip tile is on by default
    // (`tileVisible: true`) so accounts that already sync a VO2max sample
    // see cardio fitness without hunting through Settings → Dashboard; the
    // tile self-gates on having any VO2_MAX sample (see `showVo2Tile` in
    // page.tsx), so accounts with no sample still get a clean dashboard.
    // The chart row stays off (`visible: false`) — VO2max charts live on
    // the /insights/cardio-fitness and /insights/pulse sub-pages.
    { id: "vo2Max", visible: false, tileVisible: true, order: 18 },
    // v1.4.32 — Recent workouts dashboard tile. Default-visible so
    // brand-new accounts discover the workout surface without
    // hunting through Settings; the tile self-gates on a non-empty
    // workouts list and renders an Apple-Health onboarding hint
    // otherwise.
    { id: "recentWorkouts", visible: true, tileVisible: true, order: 19 },
    // v1.11.2 — v1.10 additive HealthKit signals, pinnable but
    // default-invisible on both surfaces. The user opts in via
    // Settings → Dashboard; each tile self-gates on having any sample.
    { id: "cardioRecovery", visible: false, tileVisible: false, order: 20 },
    { id: "sixMinuteWalk", visible: false, tileVisible: false, order: 21 },
    { id: "stairAscentSpeed", visible: false, tileVisible: false, order: 22 },
    { id: "stairDescentSpeed", visible: false, tileVisible: false, order: 23 },
    {
      id: "breathingDisturbances",
      visible: false,
      tileVisible: false,
      order: 24,
    },
    { id: "falls", visible: false, tileVisible: false, order: 25 },
    { id: "walkingSteadiness", visible: false, tileVisible: false, order: 26 },
    // v1.18.2 — Vorsorge summary card. Chart-row only (no strip tile), so
    // `tileVisible` is forced false. v1.20.0 — flipped `visible: true` so
    // preventive-care reminders surface on / by default; the card self-gates
    // (see page.tsx) and shows nothing for accounts without due reminders.
    { id: "vorsorge", visible: true, tileVisible: false, order: 27 },
    // v1.29 — fluid intake strip tile. On by default (`tileVisible: true`)
    // like the v1.28.52 vitals cluster; self-gates on having water data
    // (see `showWaterIntakeTile` in page-client.tsx) AND on the `nutrients`
    // module (opt-in, default off), so an account that never enabled
    // nutrients or never logged water sees a clean dashboard.
    { id: "waterIntake", visible: false, tileVisible: true, order: 28 },
    // Energy intake (`NUTRIENT_ENERGY`): opt-in, since not every account that
    // syncs meals wants a calorie figure first; then gated like water.
    { id: "energyIntake", visible: false, tileVisible: false, order: 29 },
  ],
};

export function resolveDashboardLayout(raw: unknown): DashboardLayout {
  if (!raw || typeof raw !== "object") return DEFAULT_DASHBOARD_LAYOUT;
  const candidate = raw as Partial<DashboardLayout>;
  if (
    typeof candidate.version !== "number" ||
    !Array.isArray(candidate.widgets)
  ) {
    return DEFAULT_DASHBOARD_LAYOUT;
  }

  // Drop widget ids outside the full 27-id catalogue. v1.4.28 retired
  // the `glp1` tile; any user who saved a layout before then still has
  // the orphan id in `dashboardWidgetsJson`, and a stale-enum PUT would
  // reject the entire blob on the next save round-trip. Filtering on
  // read keeps the GET shape current-build-safe and lets the Settings
  // UI re-PUT a clean array.
  //
  // v1.7.0 — the catalogue is the 27-id superset (16 web-known + 11
  // iOS-only). The 11 iOS-only ids are RETAINED here so a layout the
  // native client persisted round-trips intact on GET; the web render
  // path looks up only its own 16 ids and silently ignores the rest
  // (it never iterates id→component generically). A genuinely-unknown
  // id (typo / retired tile) outside the 27 still drops.
  const knownIds = new Set<string>(DASHBOARD_WIDGET_CATALOGUE_IDS);
  const filtered = candidate.widgets.filter((w) => knownIds.has(w.id));

  // Merge with defaults so new WEB widgets introduced in later versions
  // show up automatically (invisible by default, users opt-in). Only the
  // 16 web defaults are auto-appended — iOS-only ids only ever appear in
  // a layout once a native client has explicitly sent them, so they are
  // never seeded for a web-only account.
  const savedIds = new Set(filtered.map((w) => w.id));
  const missing = DEFAULT_DASHBOARD_LAYOUT.widgets.filter(
    (w) => !savedIds.has(w.id),
  );
  const maxOrder = Math.max(0, ...filtered.map((w) => w.order));
  const appended = missing.map((w, i) => ({
    ...w,
    visible: false, // default-invisible on auto-upgrade
    tileVisible: false,
    order: maxOrder + 1 + i,
  }));

  // Default `tileVisible` to mirror `visible` for legacy entries that
  // never had the field (the v1.4.15 schema upgrade). Users who saved
  // a layout before this release see no behavioural change until they
  // explicitly toggle the new strip switch. A deprecated pin is dropped and
  // changes nothing.
  const normalized = filtered.map(({ pinned: _pinned, ...w }) => ({
    ...w,
    tileVisible: tileOn(w),
  }));

  // The chosen rings, in order (`hero-rings.ts`).
  const rings = heroRingLayout(
    resolveChosenHeroRings(
      candidate.selectedScoreRings,
      candidate.heroRingOrder,
    ),
    candidate.heroRingsVersion,
  );
  // A pin read here came past 0693 (a pre-1.51 settings backup restored).
  const pinned = candidate.widgets.some((w) => w.pinned === true);

  return {
    version: DASHBOARD_LAYOUT_VERSION,
    widgets: [...normalized, ...appended].sort((a, b) => a.order - b.order),
    // v1.4.16 — clamp unknown / missing comparison values to
    // "none" so the dashboard renders the pre-B8 behaviour for legacy
    // layouts and refuses to act on a value it doesn't recognise.
    comparisonBaseline: isComparisonBaseline(candidate.comparisonBaseline)
      ? candidate.comparisonBaseline
      : "none",
    // v1.4.18 — per-chart overlay prefs. Drop unknown chart keys and
    // coerce non-boolean toggle values back to false so a stale
    // client cannot poison the dashboard with values the renderer
    // doesn't know how to draw.
    chartOverlayPrefs: coerceChartOverlayPrefsMap(candidate.chartOverlayPrefs),
    ...rings,
    enabledHeroItemKinds: coerceEnabledHeroItemKinds(
      candidate.enabledHeroItemKinds,
    ),
    // Hero primary content: unknown / missing values resolve to the
    // default "score" so a stale client cannot swap the hero to a
    // composition the renderer doesn't know how to draw.
    hero: coerceHeroPrimaryContent(candidate.hero),
    // Only an explicit `false` hides the top card; anything else shows it.
    todayCardVisible: candidate.todayCardVisible !== false,
    tilesExpanded: candidate.tilesExpanded === true,
    ...(candidate.tilesCustomized === true || pinned
      ? { tilesCustomized: true }
      : {}),
  };
}

export function serializeDashboardLayout(
  layout: DashboardLayout,
): DashboardLayout {
  const rings = heroRingLayout(
    resolveChosenHeroRings(layout.selectedScoreRings, layout.heroRingOrder),
    layout.heroRingsVersion,
  );
  const enabledHeroItemKinds = coerceEnabledHeroItemKinds(
    layout.enabledHeroItemKinds,
  );
  const hero = coerceHeroPrimaryContent(layout.hero);
  return {
    version: DASHBOARD_LAYOUT_VERSION,
    widgets: layout.widgets
      .slice()
      .sort((a, b) => a.order - b.order)
      .map(({ pinned: _pinned, ...w }, i) => ({
        ...w,
        // Persist tileVisible explicitly so a follow-up read of the
        // saved layout doesn't have to re-mirror from `visible` and
        // discard the user's actual choice. A deprecated pin is never
        // stored and changes nothing.
        tileVisible: tileOn(w),
        order: i, // normalize to 0-based dense order
      })),
    // v1.4.16 — persist the comparison baseline explicitly.
    comparisonBaseline: isComparisonBaseline(layout.comparisonBaseline)
      ? layout.comparisonBaseline
      : "none",
    // v1.4.18 — persist per-chart overlay prefs verbatim through the
    // same coercion the resolver runs so the wire shape is stable.
    chartOverlayPrefs: coerceChartOverlayPrefsMap(layout.chartOverlayPrefs),
    // The chosen rings, through the resolver's rule.
    ...rings,
    // Every kind enabled is the forward-compatible default, so omit it from
    // storage. Empty and partial arrays remain explicit user choices.
    ...(enabledHeroItemKinds.length === HERO_ITEM_KINDS.length
      ? {}
      : { enabledHeroItemKinds }),
    // The default "score" is omitted from storage (same forward-compatible
    // contract as `enabledHeroItemKinds`), so an untouched account's blob
    // is byte-identical to the pre-field shape.
    ...(hero === DEFAULT_HERO_PRIMARY_CONTENT ? {} : { hero }),
    // Shown is the default and is omitted the same way.
    ...(layout.todayCardVisible === false ? { todayCardVisible: false } : {}),
    ...(layout.tilesExpanded === true ? { tilesExpanded: true } : {}),
    ...(layout.tilesCustomized === true ? { tilesCustomized: true } : {}),
  };
}
