# SparkyFitness integration

HealthLog can pull meals, nutrients and daily water intake read-only from a
SparkyFitness instance (v1.14.1 HTTP interface). Public origins work without
an allowlist. Access to a private or local destination is an operator decision
and is denied unless its exact origin is listed in
`SPARKYFITNESS_PRIVATE_ORIGINS`.

The connector sits behind the opt-in **Nutrition** (`nutrients`) module. Turn
that module on in **Settings > Modules** before connecting.

## Private-network access

Set a comma-separated list of complete origins in `SPARKYFITNESS_PRIVATE_ORIGINS`:

```env
SPARKYFITNESS_PRIVATE_ORIGINS="https://sparky.internal.example:443,http://10.20.30.40:8080"
```

Each entry is an exact normalised `scheme://host:port` trust unit:

- only `http` and `https` are accepted;
- scheme, hostname and effective port must all match;
- paths, query strings, fragments, embedded credentials and wildcards are
  rejected;
- approving one hostname does not approve subdomains, sibling hosts or a
  different port;
- the unspecified address, link-local and cloud-metadata ranges cannot be
  listed, and a listed hostname that resolves there is refused at connect time;
  loopback (`http://localhost:8080`, `http://127.0.0.1:8080`) stays grantable
  for host-networking deployments; and
- any malformed non-empty entry fails evaluation instead of silently weakening
  the configured policy.

The grammar is shared with `NIGHTSCOUT_PRIVATE_ORIGINS` and
`DAWARICH_PRIVATE_ORIGINS`. Do not put a SparkyFitness API key or embedded
credentials into the allowlist. Restart the application after changing the
environment.

## Connect safely

A public address needs `https://`: over plain `http://` the API key could be
read on the way. A host you listed above with its exact `http://` origin is
exempt.

1. Create a **read-only** API key in SparkyFitness. HealthLog sends it in the
   `X-API-Key` header and never writes back to SparkyFitness.
2. For a private instance, configure `SPARKYFITNESS_PRIVATE_ORIGINS` first and
   restart HealthLog.
3. Open **Settings > Integrations > SparkyFitness**, enter the instance base
   URL (including any reverse-proxy sub-path) and the read-only API key, then
   connect.

HealthLog probes the instance with a single-day read before storing anything.
The URL and API key are encrypted at rest and participate in encryption key
rotation.

## What is synced and how

- **Food entries** (`GET {base}/api/food-entries/range/{from}/{to}`):
  - Stored as meal entries through the standard meal writer under source
    `SPARKYFITNESS` with external ID `sf:<id>` and encrypted meal names.
  - SparkyFitness reports nutrient values per `serving_size`, so HealthLog
    computes `value * quantity / serving_size`. Rows with a missing or zero
    `serving_size` are skipped and counted rather than guessed.
  - Only nutrients present in HealthLog's nutrient catalogue are stored, with
    canonical unit conversion where units differ. A food entry
    carries its `custom_nutrients` as name and amount only, so HealthLog reads
    the units from `GET {base}/api/custom-nutrients` and imports those whose
    name is a known catalogue nutrient. If that list cannot be read, the run
    leaves the stored meals as they are.
  - `entry_time` carries no time zone and is interpreted in the user's profile
    time zone. Entries without `entry_time` are anchored at 12:00 local time.
- **Day totals and water** (`GET {base}/api/v2/measurements/water-intake/{date}`):
  - Written through the shared nutrient day-total writer under source
    `SPARKYFITNESS`.
  - `SPARKYFITNESS` belongs to the day-total source group alongside
    `APPLE_HEALTH`, `HEALTH_CONNECT` and `EXTERNAL`, so reads apply the
    "largest day-total source counts" rule and do not double-count with Apple
    Health or Health Connect. Manual water entries and supplement doses remain
    additive.
- **Schedule and window**:
  - The first sync reads the last 90 days month by month.
  - Hourly syncs re-read the last 14 days to pick up edits and deletions, plus
    one full 90-day pass every 24 hours.
- **Deletions and safety**:
  - Rows missing from a completely and validly read range are soft-deleted with
    source-deletion semantics (`sourceDeletedAt`). Meals deleted by the person
    inside HealthLog (`deletedByPersonAt`) never return on later syncs.
  - A sync removes only what the same connection (address and key) wrote. After
    connecting another instance or account, the meals and water of the earlier
    one stay, and a day counts the meals of one connection only. The same
    account under a new address or key is recognised by its meal ids.
  - A failed, timed-out, truncated or malformed response (including a non-array
    food-entries payload) never deletes stored meals or water totals.

## DNS pinning and redirects

Every outbound request goes through `safeFetch` with a 15-second timeout, a
body size cap and no redirects followed. Public hosts are resolved and pinned
to public addresses at connect time. Removing an origin from
`SPARKYFITNESS_PRIVATE_ORIGINS` blocks the next fetch immediately.

## Disconnect

Disconnecting clears the stored URL, API key and full-sync timestamp and stops
future syncs. Meals and nutrient day totals already imported remain in your
record.
