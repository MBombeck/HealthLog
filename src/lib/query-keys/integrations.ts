/**
 * Query keys — external integrations: API tokens, Telegram, Withings,
 * WHOOP, and the Apple Health export import job.
 * Part of the centralized factory; aggregated in `./index.ts`.
 */
export const integrationKeys = {
  tokens: () => ["tokens"] as const,
  // How many EXTERNAL readings belong to no measurement token (#1272). Under
  // the `["tokens"]` prefix, so a mint or a revoke refreshes it too.
  measurementTokenSummary: () => ["tokens", "measurements", "summary"] as const,
  // v1.22.0 — MCP connector tokens (the dedicated `health:read` scope minted
  // for the remote MCP endpoint). Distinct key from `tokens()` so the MCP
  // settings card's mint / revoke mutations invalidate only this list.
  mcpTokens: () => ["mcp-tokens"] as const,
  // MCP — OAuth connector connections (the revocable unit for a remote
  // client authorized through the OAuth bridge). Distinct from `mcpTokens()` so
  // a connection revoke invalidates only the connection list.
  mcpConnections: () => ["mcp-connections"] as const,
  telegram: () => ["telegram"] as const,
  telegramSettings: () => ["telegram", "settings"] as const,
  withings: () => ["withings"] as const,
  /**
   * v1.4.42 — the per-card Withings status read.
   * Shares the `["withings"]` prefix with `withings()` so a disconnect
   * mutation invalidates both at once.
   */
  withingsStatus: () => ["withings", "status"] as const,
  whoop: () => ["whoop"] as const,
  /**
   * Per-card WHOOP status read. Shares the `["whoop"]` prefix with `whoop()`
   * so a disconnect / credentials mutation invalidates both at once.
   */
  whoopStatus: () => ["whoop", "status"] as const,

  // v1.27.0 — Google Health (Fitbit + Pixel Watch + Fitbit Air) integration
  // card. Reads status off the consolidated /api/integrations/status envelope
  // (like WHOOP); the connect/disconnect/credentials/sync mutations
  // invalidate this key so the card repaints.
  googleHealth: () => ["google-health"] as const,

  // v1.17.0 — Nightscout CGM integration card. Reads status off the
  // consolidated /api/integrations/status envelope (like WHOOP); this
  // key stays for the card's other reads and invalidations.
  nightscout: () => ["nightscout"] as const,

  // v1.17.0 — Polar + Oura OAuth integration cards. Self-contained status
  // reads (not the consolidated /api/integrations/status envelope), so the
  // connect/disconnect mutations invalidate these single keys.
  polar: () => ["polar"] as const,
  polarStatus: () => ["polar", "status"] as const,
  oura: () => ["oura"] as const,
  ouraStatus: () => ["oura", "status"] as const,

  // v1.28.x — Strava OAuth integration card. Reads status off the consolidated
  // /api/integrations/status envelope (like WHOOP/Polar/Oura); the
  // connect/disconnect/credentials mutations invalidate this key so the card
  // repaints.
  strava: () => ["strava"] as const,
  stravaStatus: () => ["strava", "status"] as const,

  // v1.43 — the Dawarich movement context card: its status (home place and
  // country, stored days) and the instance's places, read live per query.
  dawarichStatus: () => ["dawarich", "status"] as const,
  dawarichPlaces: (query: string) => ["dawarich", "places", query] as const,

  integrationsStatus: () => ["integrations", "status"] as const,
  // The list rows. Nested under the status key so every invalidation of the
  // envelope (a connect, a sync, a disconnect) refreshes the list as well.
  integrationsOverview: () => ["integrations", "status", "overview"] as const,
  /**
   * What one integration keeps out of the sync (#1814): the source's metrics
   * and the person's rules. Under the status key, so a sync refreshes the
   * metric list with the rest.
   */
  integrationsSyncExclusions: (source: string) =>
    ["integrations", "status", "sync-exclusions", source] as const,
  // Apple Health live-sync freshness comes from the existing HealthKit config
  // endpoint. It is intentionally separate from the OAuth integration ledger:
  // a received-data timestamp proves ingest activity, not a web connection.
  healthKitStatus: () => ["integrations", "healthkit"] as const,

  /**
   * v1.15.7 — in-flight Apple Health `export.zip` import. Keyed by the
   * `jobId` returned from `POST /api/import/apple-health-export` so the
   * Export & Import settings area can poll
   * `GET /api/import/apple-health-export/[jobId]/status` with a
   * `refetchInterval` while the job is running and stop on a terminal
   * state. Each upload mints its own key, so a re-upload (or a second
   * archive) never collides with a previous job's cached status.
   */
  importJobStatus: (jobId: string) =>
    ["import", "apple-health", "status", jobId] as const,

  /**
   * v1.42 (#972) — the account's latest Health Connect export import. One key
   * per account rather than per job: the status route answers the newest
   * job, so the card shows the last outcome after a reload as well.
   */
  healthConnectImportStatus: () =>
    ["import", "health-connect", "status"] as const,

  /** The account's latest activity FIT file import, like Health Connect's. */
  fitImportStatus: () => ["import", "fit", "status"] as const,

  /** The WebDAV or Nextcloud folder the Health Connect export is fetched from. */
  healthConnectRemote: () => ["import", "health-connect", "remote"] as const,

  /**
   * The account's latest Gadgetbridge or FHIR Bundle import, one key per
   * kind: the two status routes answer different jobs.
   */
  recordFileImportStatus: (kind: "gadgetbridge" | "fhir_bundle") =>
    ["import", "record-file", kind, "status"] as const,
};
