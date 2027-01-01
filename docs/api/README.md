# HealthLog API Spec

`openapi.yaml` is the OpenAPI 3.1 description for the HealthLog
Next.js API and the source of truth for the native iOS client's DTO
codegen. The file is **generated**: `pnpm openapi:generate` emits it
from the Zod registry under `src/lib/openapi/` (`registry.ts` plus the
route modules in `src/lib/openapi/routes/`). Do not edit the YAML by
hand; the next generation overwrites it, and CI (`openapi:check`)
fails the build when the committed YAML drifts from the registry.

The MCP server is documented separately — it is a distinct contract over
JSON-RPC, not part of the REST OpenAPI spec:

- [`mcp-capabilities.md`](./mcp-capabilities.md) — the tool, resource, and
  prompt catalogue, the grounding contract, and the write model.
- [`mcp-skills.md`](./mcp-skills.md) — building a connector or skill on
  top of it.
- [`../self-hosting/mcp.md`](../self-hosting/mcp.md) — enabling and
  connecting the surface (operator guide).

## Preview locally

Open an interactive Redoc preview in your browser:

```bash
npx @redocly/cli preview docs/api/openapi.yaml
```

Generate static HTML for sharing:

```bash
npx @redocly/cli build-docs docs/api/openapi.yaml --output docs/api/index.html
```

## Validate

```bash
npx @redocly/cli lint docs/api/openapi.yaml
```

CI does not run this lint; read its output against the current file
before treating a warning as a regression.

## Layout

- **`info`** — title, description, and `version` mirrored automatically
  from `package.json` at generation time. Never bump it by hand.
- **`servers`** — `https://healthlog.example.com` as the self-hosted
  placeholder plus `http://localhost:3000` for local development.
- **`tags`** — domain groupings; the declared set lives at the top of
  the generated file.
- **`securitySchemes`**:
  - `bearerAuth` — `hlk_*` API tokens. A scope grants what it names and
    nothing adjacent, so where a token comes from decides what it reaches:
    - a completed password / passkey / refresh exchange mints the
      cookie-equivalent `["*"]` token the native client carries;
    - a medication's own API-endpoint toggle mints `medication:ingest` plus
      `medication:<id>:ingest`, the pair `/api/ingest/medication` gates on;
    - `POST /api/mcp/tokens` mints `health:read` (optionally plus
      `health:write`), audience-bound to `/mcp` and refused on REST writes;
    - `POST /api/tokens/measurements` mints `measurements:write`, accepted by
      `POST /api/measurements`, `POST /api/measurements/batch`,
      `POST /api/custom-metrics/{id}/entries`, `POST /api/nutrients/batch`,
      `POST /api/nutrition/meals/batch` and `POST /api/ingest/openscale` only, on the holder's own record only.
      The readings, nutrient day totals and meals it writes carry
      `source: EXTERNAL`
      and are linked to the token; whether the HealthLog app writes them into
      Apple Health is the token's `mirrorToAppleHealth` setting (off by
      default, changed with `PATCH /api/tokens/{id}`), resolved onto every
      measurement row as `appleHealthMirror`;
    - `POST /api/tokens/workouts` mints `workouts:write`, accepted by
      `POST /api/workouts/batch` only, on the holder's own record only; the
      workouts it writes carry `source: EXTERNAL`;
    - `POST /api/tokens/documents` mints `documents:write`, accepted by
      `POST /api/documents/inbound` and `GET /api/documents/inbound/source`
      only;
    - `POST /api/tokens/environment-home` mints `environment:home:activate`,
      accepted by `PUT /api/environment/homes/active` only, on the holder's
      own account; it cannot read a home;
    - `POST /api/health-connect/pair` exchanges a pairing code for
      `health-connect:write`, the token of one paired Android device, accepted
      by `GET /api/health-connect/state` and `POST /api/health-connect/batch`
      only. Those two refuse a cookie session and a `["*"]` token with 403
      `health-connect.device_token_required`.

    `POST /api/tokens` is **not** among them — that generic mint was removed in
    v1.30.17. The path still lists (`GET`) and revokes (`DELETE /api/tokens/{id}`)
    every token above, whichever surface issued it.

  - `cookieAuth` — HttpOnly session cookie set by the password and
    passkey login flows. Used by the web app and any iOS client running
    inside a web view. It is named `__Host-healthlog_session` wherever it is
    `Secure` (every HTTPS install), so no other host under the same domain
    can set it; a plain-HTTP install keeps `healthlog_session`. A cookie
    under the old name is still read and is re-issued under the new one.
- **`components.schemas`** — the request and response DTOs of the
  documented routes (e.g. `Medication`, `MedicationIntakeEvent`,
  `DashboardLayout`, `ErrorEnvelope`, `ListCapMeta`).
- **`paths`** — the client-facing REST surface. Not every
  `src/app/api/**/route.ts` is in the contract: most `/api/admin/*`
  routes, the OAuth connect/callback legs, and the webhook surfaces
  are not documented here. The `Retired` tag lists removed paths that
  answer `410 Gone`.

## Conventions

- Successful responses use the envelope `{ data, error: null }`.
- Error responses use `ErrorEnvelope`: `{ data: null, error: '<message>' }`
  plus an optional `meta` with `requestId` and a stable `errorCode` to
  branch on; a 422 adds `details.issues`.
- Lists come in three forms, each stated on its operation: `limit` +
  `offset` pages, opaque `cursor` pages (`/api/sync/changes`,
  `/api/documents/inbound`, the two chat histories), and capped lists whose
  response carries `meta: { truncated, limit }` (`ListCapMeta`).
- All timestamps are ISO 8601 / RFC 3339 (`format: date-time`) in UTC.
- IDs are CUIDs (opaque strings).

## Updating the spec

When adding or changing routes:

1. Update the relevant route handler under `src/app/api/**/route.ts`.
2. Change the Zod schemas and their `.meta()` registrations under
   `src/lib/openapi/` (registry entry plus the matching module in
   `src/lib/openapi/routes/`). Keep `operationId` camelCase and
   stable; the iOS codegen keys off it.
3. Run `pnpm openapi:generate` and commit the regenerated
   `openapi.yaml` alongside the schema change. CI's `openapi:check`
   fails on drift.
4. Never edit the YAML directly and never bump `info.version` by
   hand; the version follows `package.json` at generation time.
