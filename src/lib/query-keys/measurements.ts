/**
 * Query keys — measurements, sleep night, and per-chart aggregate reads.
 * Part of the centralized factory; aggregated in `./index.ts`.
 */
export const measurementKeys = {
  measurements: () => ["measurements"] as const,

  /**
   * v1.15.13 — the measurements management-list read with its full filter
   * + sort + pagination state baked into the key so the cache slot is
   * correct for every filter combination (a `sourceEq` / date-range /
   * type / page / sort change re-keys instead of poisoning a shared
   * slot). Rides under the `["measurements"]` prefix so
   * `measurementDependentKeys` (and a bulk-delete invalidation) reaches
   * every slot at once. `mode` distinguishes the synthetic day-grouped /
   * sleep-night branches from the plain `raw` list.
   */
  measurementsList: (params: {
    type: string | undefined;
    sourceEq: string | undefined;
    from: string | undefined;
    to: string | undefined;
    valueMin: number | undefined;
    valueMax: number | undefined;
    page: number;
    sortBy: string;
    sortDir: string;
    mode: "raw" | "groupBy=day" | "sleep-night";
  }) =>
    [
      "measurements",
      "list",
      params.type ?? null,
      params.sourceEq ?? null,
      params.from ?? null,
      params.to ?? null,
      params.valueMin ?? null,
      params.valueMax ?? null,
      params.page,
      params.sortBy,
      params.sortDir,
      params.mode,
    ] as const,

  /**
   * What "Delete all matching" would delete under the list's filters
   * (`POST /api/measurements/delete-matching` with `preview: true`). Under
   * the `["measurements"]` prefix, so any measurement write re-reads it.
   */
  measurementsDeleteMatchingPreview: (params: {
    type: string | undefined;
    sourceEq: string | undefined;
    from: string | undefined;
    to: string | undefined;
    valueMin: number | undefined;
    valueMax: number | undefined;
  }) =>
    [
      "measurements",
      "delete-matching-preview",
      params.type ?? null,
      params.sourceEq ?? null,
      params.from ?? null,
      params.to ?? null,
      params.valueMin ?? null,
      params.valueMax ?? null,
    ] as const,

  /**
   * The person's latest manual readings (`GET /api/measurements?sourceEq=
   * MANUAL`), from which the add form and the capture picker read which
   * types they log by hand. Under the `["measurements"]` prefix, so a save
   * re-orders them.
   */
  measurementsRecentManual: () => ["measurements", "recent-manual"] as const,

  /**
   * The latest readings of one type (`GET /api/measurements?type=`), for
   * the add form's "Last …" line and the glucose context default. Under the
   * `["measurements"]` prefix.
   */
  measurementsTypeHistory: (type: string) =>
    ["measurements", "type-history", type] as const,

  /**
   * The stored sleep apnea figures around one night, every source
   * (`GET /api/measurements?type=&from=&to=` once per type), for the form
   * that enters a night at once. Under the `["measurements"]` prefix.
   */
  measurementsPapNight: (date: string, timeZone: string) =>
    ["measurements", "pap-night", date, timeZone] as const,

  /**
   * The last month of one score type's stored rows, every source, newest
   * first (`GET /api/measurements?type=&from=`), for the surfaces that name a
   * device's own score by its source and keep it apart from HealthLog's
   * proxy. Under the `["measurements"]` prefix, so a sync re-reads it.
   */
  measurementsScoreRows: (type: string) =>
    ["measurements", "score-rows", type] as const,

  /**
   * v1.11.5 — last-night hypnogram (`GET /api/sleep/night`). The `date`
   * discriminator lets the night-picker step back through recent nights
   * without colliding caches; `undefined` is the most-recent night.
   */
  sleepNight: (date?: string) => ["sleep-night", date ?? "latest"] as const,

  /**
   * v1.17.0 — sleep-rhythm read (`GET /api/sleep/rhythm`): the
   * server-authoritative sleep-debt + chronotype DTO. Reads the same raw
   * SLEEP_DURATION rows the night view does, so a sleep write invalidates
   * it through the shared measurement-dependent set.
   */
  sleepRhythm: () => ["sleep-rhythm"] as const,

  /**
   * v1.4.40 — per-chart daily-aggregate fetch from the dashboard
   * + insights chart row. Pre-fix the key was bare `["chart-data", …]`
   * across the codebase, which excluded it from
   * `measurementDependentKeys` and left chart caches stale for up to
   * 60 s after a measurement save (audit-C2). Routing through the
   * factory pulls every variant under a single
   * `["chart-data"]` invalidation prefix so a mutation refreshes the
   * tile strip + the chart row in lockstep.
   *
   * The shape carries the heavy parameter list because the chart query
   * is bounded by metric set, value mode, BMI divisor, timezone, and
   * fetch window; the factory packs those into a single tuple to keep
   * the cache layout byte-identical with the pre-v1.4.40 layout.
   */
  /**
   * Prefix key — invalidates every `chartData(…)` / `chartSeriesBatch(…)`
   * slot at once via TanStack's hierarchical-prefix semantics. For call
   * sites outside the factory that need the whole per-chart cache flushed
   * (a source-priority reorder changes every chart's canonical-row picks).
   */
  chartDataRoot: () => ["chart-data"] as const,

  chartData: (
    types: string,
    valueMode: string,
    bmiDivisor: string | number,
    timezone: string,
    fromIso: string,
    toIso: string,
    // v1.7.0 — display-time value scale (e.g. m/s → km/h via 3.6).
    // Defaults to 1 so every pre-v1.7.0 caller packs a byte-identical
    // tuple; a non-default scale re-keys the cache so the processed
    // (scaled) series doesn't bleed across charts that share the
    // underlying raw window.
    valueScale: number = 1,
    // v1.18.6 — read-mode discriminator ("preloaded" vs "fetch"). The
    // dashboard's batched-slice render and a self-fetch must not share a
    // cache entry, otherwise a range-tab change (which drops batched
    // coverage) could read a batched slice. Defaults to "" and is only
    // appended when set, so every pre-v1.18.6 caller packs a
    // byte-identical tuple and the existing cache layout is unchanged.
    readMode: string = "",
    // #1331 — the part of the day the series is narrowed to. Appended only
    // when set (behind the read mode, which then always rides), so the
    // whole-day key of every chart stays as it was.
    partOfDay: string = "",
    // One source's readings only (the device-scores page). Appended only
    // when set, like the part of the day.
    sourceEq: string = "",
  ) => {
    const base = [
      "chart-data",
      types,
      valueMode,
      bmiDivisor,
      timezone,
      fromIso,
      toIso,
      valueScale,
    ] as const;
    if (sourceEq) return [...base, readMode, partOfDay, sourceEq] as const;
    if (partOfDay) return [...base, readMode, partOfDay] as const;
    return readMode ? ([...base, readMode] as const) : base;
  },

  /**
   * #1331 — blood pressure by part of the day
   * (`GET /api/measurements/blood-pressure/time-of-day?days=`). Under the
   * `["measurements"]` prefix, so a new reading refreshes it with the list.
   */
  bpTimeOfDay: (days: number) =>
    ["measurements", "bp-time-of-day", days] as const,

  /**
   * The guided blood pressure week (`GET /api/measurements/blood-pressure/
   * home-week`). Under the `["measurements"]` prefix, so a new reading
   * refreshes its progress.
   */
  bpHomeWeek: () => ["measurements", "bp-home-week"] as const,

  /**
   * #1367 — the glucose-ketone index series
   * (`GET /api/measurements/series?kind=glucoseKetoneIndex&days=`). Under the
   * `["measurements"]` prefix, so a new glucose or ketone reading refreshes it.
   */
  glucoseKetoneIndexSeries: (days: number) =>
    ["measurements", "glucose-ketone-index", days] as const,

  /**
   * The screen-time days (`GET /api/screen-time?days=`). Under the
   * `["measurements"]` prefix, so a sync that writes the day figures
   * refreshes the breakdown with them.
   */
  screenTimeDays: (days: number) =>
    ["measurements", "screen-time", days] as const,

  /**
   * v1.18.7 — per-day drill-down list for one `MeasurementType`
   * (`GET /api/measurements?type=&dayKey=`), opened from a values-list
   * day row. Keyed by `(type, dayKey)` so each expanded day caches its own
   * slot, under the `["measurements"]` prefix so an edited or deleted reading
   * leaves the open day together with the day's total above it.
   */
  measurementDrilldown: (type: string, dayKey: string) =>
    ["measurements", "drilldown", type, dayKey] as const,

  /**
   * v1.18.7 — per-metric personal-records read (`GET /api/personal-records`)
   * backing the decorative PR badge on a metric tile. Per-metric key so two
   * tiles never share a cache slot; its own `["personal-records"]` prefix.
   */
  personalRecordsByMetric: (metric: string) =>
    ["personal-records", "by-metric", metric] as const,

  /**
   * v1.18.6 — batched dashboard daily series
   * (`GET /api/measurements/series-batch`). Shares the `chart-data`
   * prefix so a fresh measurement evicts it alongside the per-chart
   * caches (it lands in `measurementDependentKeys`). Keyed by the
   * comma-joined type list + the ISO window so a changed visible-chart
   * set or window re-fetches cleanly.
   */
  chartSeriesBatch: (types: string, fromIso: string, toIso: string) =>
    ["chart-data", "series-batch", types, fromIso, toIso] as const,
};
