# `docs/` — internal reference + operator playbooks

The user-facing documentation lives at **<https://docs.healthlog.dev>** —
that's the canonical surface for self-hosting guides, integration
walkthroughs, AI-provider setup, and the doctor-report workflow.

The files in this directory are the internal operator playbooks, audit
notes, and machine-readable specs that ship alongside the source:

- [`api/`](./api/) — the OpenAPI 3.1 spec for the native-client subset
  (iOS DTO codegen target). See [`api/README.md`](./api/README.md) for
  the preview commands. Also home to the MCP-server contract:
  [`api/mcp-capabilities.md`](./api/mcp-capabilities.md) (tools,
  resources, prompts, write model) and
  [`api/mcp-skills.md`](./api/mcp-skills.md) (building a connector / skill).
- [`ops/`](./ops/) — operator runbooks: deploy, backup / restore,
  encryption-key rotation, password reset and account recovery, env
  checks, TLS pinning, data repair. These are what an operator reaches
  for during an incident.
- [`self-hosting/`](./self-hosting/) — operator notes next to the code:
  [`getting-started.md`](./self-hosting/getting-started.md) (install and
  updates, the page the boot log points at),
  [`channels.md`](./self-hosting/channels.md) (the release, edge and
  nightly images and the compose line for each), the TrueNAS, Unraid and
  Portainer installs with their catalog templates, Tailscale, the reverse
  proxy, horizontal scaling (`HEALTHLOG_PROCESS_TYPE=web|worker|all`),
  notification channels, the environment module, document sources and
  reproductive-health data. Includes
  [`self-hosting/mcp.md`](./self-hosting/mcp.md) — enabling the
  off-by-default MCP connector and pointing Claude.ai / ChatGPT /
  Claude Desktop at it, and [`self-hosting/sso.md`](./self-hosting/sso.md)
  — OIDC SSO login: IdP setup, the identity-pinning security model,
  `OIDC_ONLY` consequences, and the break-glass runbook. Also
  [`self-hosting/geolite2.md`](./self-hosting/geolite2.md) — bringing your
  own offline GeoLite2 databases via `GEOLITE2_DIR` instead of sending
  login IPs to a third-party lookup. And
  [`self-hosting/account-sharing.md`](./self-hosting/account-sharing.md) —
  letting one account on the instance open another's health record: the
  three access levels, the eight sections a grant can be narrowed to,
  managed profiles for somebody with no login and the guardians who look
  after them, what revocation does and does not undo, and which trust
  properties of the instance are unchanged by any of it. And
  [`self-hosting/support.md`](./self-hosting/support.md) — reporting a
  problem: error ids, the support info every account can copy, the
  operator's redacted support report, and finding an error in the admin log.
  And [`self-hosting/apple-wallet.md`](./self-hosting/apple-wallet.md) —
  how the emergency card's Apple Wallet pass is signed, by the project's
  signing service by default or with your own Pass Type ID
  (`WALLET_APPLE_*`). And
  [`self-hosting/google-drive-webdav.md`](./self-hosting/google-drive-webdav.md):
  a Google Drive folder as the Health Connect source, served as WebDAV by
  one rclone container. And
  [`self-hosting/document-folders.md`](./self-hosting/document-folders.md):
  documents read from a Google Drive folder or a folder on the server.
- [`using/`](./using/) — notes on using the app that sit close to the
  code. HealthLog describes your own data; it does not diagnose, and a
  pattern it shows is not a cause. [`using/search.md`](./using/search.md) covers the command palette's
  record search: opening it, what it finds, how matching works, and its
  limits on very large and shared records.
  [`using/cycle-calendar-feed.md`](./using/cycle-calendar-feed.md) covers
  subscribing to the cycle forecast from Google, Apple or Outlook, and
  [`using/care-calendar-feed.md`](./using/care-calendar-feed.md) the same for
  booked visits, check-ups and vaccination boosters coming due.
  [`using/pregnancy.md`](./using/pregnancy.md) covers the pregnancy and
  postpartum state of cycle tracking, and
  [`using/emergency-card.md`](./using/emergency-card.md) the emergency card,
  its offline copy, the wallet card and its QR link.
  [`using/nutrients.md`](./using/nutrients.md) explains the nutrients page:
  its range, which days count, and the reference against your own target.
  [`using/energy-balance.md`](./using/energy-balance.md) explains the daily
  energy balance, when a day has none, and how it reaches the correlations
  and the Coach.
  [`using/meals.md`](./using/meals.md) covers meals from a food tracker, the
  after-meal view, and the meal batch for developers.
  [`using/mood-entry.md`](./using/mood-entry.md) shows how to choose which
  sections a mood entry shows, and in what order.
  [`using/scheduled-doctor-report.md`](./using/scheduled-doctor-report.md)
  covers filing the doctor report into the documents every month, quarter
  or year.
  [`using/lasting-change-notification.md`](./using/lasting-change-notification.md)
  covers the opt-in notification about a vital that settled at a new level.
  [`using/sync-stalled-notification.md`](./using/sync-stalled-notification.md)
  covers the notification about a daily source that has gone quiet.
  [`using/sleep-apnea-therapy.md`](./using/sleep-apnea-therapy.md) covers
  the four figures of a CPAP, APAP or bilevel device.
  [`using/seizure-diary.md`](./using/seizure-diary.md) covers the seizure
  diary.
  [`using/treatment-series.md`](./using/treatment-series.md) covers courses
  of several visits, such as a physiotherapy prescription.
  [`using/visit-questions.md`](./using/visit-questions.md) covers writing
  down what to ask at a visit, and the report that opens with it.
  [`using/blood-pressure-week.md`](./using/blood-pressure-week.md) covers the
  guided week of home readings and which of them count.
  [`using/side-effects.md`](./using/side-effects.md) covers the side-effect log
  of every medication and its section in the doctor report.
  [`using/medication-supply.md`](./using/medication-supply.md) covers the
  low-stock warning, a minimum stock of your own, and creams.
  [`using/medication-leaflets.md`](./using/medication-leaflets.md) covers
  finding a medication's official leaflet and saving its link or its PDF.
  [`using/documents-without-ai.md`](./using/documents-without-ai.md) covers
  what the server reads with no AI: text layers, scans by OCR, and lab
  values read by rule into the review.
- [`migration/`](./migration/) — migration notes. Currently only
  v1.3 to v1.4; later releases are covered by `CHANGELOG.md` and
  <https://docs.healthlog.dev>.
- [`integrations/`](./integrations/) — per-integration reference:
  Withings, WHOOP, Google Health, Strava, Nightscout, Dawarich, SparkyFitness
  and Garmin;
  the Apple Health, Health Connect (upload or a WebDAV folder), Gadgetbridge
  ([`gadgetbridge.md`](./integrations/gadgetbridge.md)), FHIR R4 Bundle
  ([`fhir-bundle-import.md`](./integrations/fhir-bundle-import.md)),
  document and data imports (openScale and Daylio included), live weigh-ins
  from openScale ([`openscale.md`](./integrations/openscale.md)); AI providers; the push relay for the App Store
  iPhone app ([`push-relay.md`](./integrations/push-relay.md)); and Home
  Assistant with its blueprint. Oura and Polar are covered on the docs site
  only.
- [`adr/`](./adr/) — architecture decision records.
- [`security/`](./security/) — the security model: authentication and
  sessions, authorization, keys and the cryptographic inventory, data
  classification, logging, network egress, limits, file handling, and the
  cycle-data threat model. Index: [`security/README.md`](./security/README.md).
- [`diagrams/`](./diagrams/) — architecture diagrams rendered through
  docs.healthlog.dev.
- [`releases/`](./releases/) — release imagery.
- [`apple-store-connect-checklist.md`](./apple-store-connect-checklist.md)
  — the iOS submission gate.
- [`codex-protocol-spec.md`](./codex-protocol-spec.md) — Codex / ChatGPT
  OAuth protocol reverse-engineering notes.
- [`contributing/release-policy.md`](./contributing/release-policy.md): when
  a release happens, what a patch may contain, and the out-of-schedule
  exceptions.
- [`contributing/ui-standards.md`](./contributing/ui-standards.md) — the
  binding UI standards: card anatomy, spacing, text colour, tokens and
  which primitive to use where. Read before touching any surface.
- [`contributing/benchmarks.md`](./contributing/benchmarks.md) — the
  large-account benchmark (latency and statements per request) and the
  statement budgets on the hot routes.
- [`contributing/testing.md`](./contributing/testing.md) — which suite a
  test belongs in, the route test kit, the integration database, sharding,
  property and mutation tests, and the flaky-test quarantine.
- [`ui-guidelines.md`](./ui-guidelines.md) — UI / a11y house style; where
  it disagrees with the UI standards, the standards win.

If you're a self-hoster looking to spin up an instance, start at
<https://docs.healthlog.dev> or jump to the [Quick Start in the project
README](../README.md#quick-start-docker-compose).
