# WHOOP field → Measurement mapping

Single source of truth for the WHOOP v2 field → HealthLog `Measurement`
mapping. Keep this in sync with `WHOOP_FIELD_MAP` and the `mapRecovery` /
`mapSleep` / `mapCycle` mappers in `map.ts`. Every WHOOP row ingests
server-side with `source = WHOOP` and `externalId = <resource-uuid>:<fieldTag>`
(the field-tag disambiguates the several measurements derived from one WHOOP
resource). WHOOP rows tag `deviceType = band`.

## Recovery (`/v2/recovery`) — record `updated_at` is `measuredAt`

| Source field                        | MeasurementType      | Unit    | fieldTag    | Note                                                                                       |
| ----------------------------------- | -------------------- | ------- | ----------- | ------------------------------------------------------------------------------------------ |
| `recovery.score.recovery_score`     | `RECOVERY_SCORE`     | score   | `recovery`  | Native WHOOP recovery. Same type as the COMPUTED proxy, distinguished by `source = WHOOP`. |
| `recovery.score.hrv_rmssd_milli`    | `HRV_RMSSD`          | ms      | `hrv_rmssd` | RMSSD — kept distinct from the SDNN `HEART_RATE_VARIABILITY`.                              |
| `recovery.score.resting_heart_rate` | `RESTING_HEART_RATE` | bpm     | `rhr`       | Cross-source picker resolves WHOOP vs Apple vs Withings.                                   |
| `recovery.score.spo2_percentage`    | `OXYGEN_SATURATION`  | %       | `spo2`      | Optional; already 0–100.                                                                   |
| `recovery.score.skin_temp_celsius`  | `SKIN_TEMPERATURE`   | celsius | `skin_temp` | Optional; distinct from `BODY_TEMPERATURE`.                                                |

A recovery record with `score === null` (WHOOP still scoring) maps to nothing.

## Sleep (`/v2/activity/sleep`) — record `end` is `measuredAt`

| Source field                                             | MeasurementType           | Unit        | fieldTag            | sleepStage |
| -------------------------------------------------------- | ------------------------- | ----------- | ------------------- | ---------- |
| `stage_summary.total_light_sleep_time_milli`             | `SLEEP_DURATION`          | minutes     | `sleep_core`        | `CORE`     |
| `stage_summary.total_slow_wave_sleep_time_milli`         | `SLEEP_DURATION`          | minutes     | `sleep_deep`        | `DEEP`     |
| `stage_summary.total_rem_sleep_time_milli`               | `SLEEP_DURATION`          | minutes     | `sleep_rem`         | `REM`      |
| `stage_summary.total_awake_time_milli`                   | `SLEEP_DURATION`          | minutes     | `sleep_awake`       | `AWAKE`    |
| `stage_summary.total_in_bed_time_milli`                  | `SLEEP_DURATION`          | minutes     | `sleep_in_bed`      | `IN_BED`   |
| `sleep_needed.{baseline,debt,strain,nap}_milli` (summed) | `SLEEP_NEED`              | minutes     | `sleep_need`        | —          |
| `sleep_needed.need_from_sleep_debt_milli`                | `SLEEP_DEBT`              | minutes     | `sleep_debt`        | —          |
| `sleep_performance_percentage`                           | `SLEEP_PERFORMANCE`       | %           | `sleep_perf`        | —          |
| `sleep_efficiency_percentage`                            | `SLEEP_EFFICIENCY`        | %           | `sleep_eff`         | —          |
| `sleep_consistency_percentage`                           | `SLEEP_CONSISTENCY`       | %           | `sleep_consistency` | —          |
| `respiratory_rate`                                       | `RESPIRATORY_RATE`        | breaths/min | `resp_rate`         | —          |
| `stage_summary.disturbance_count`                        | `SLEEP_DISTURBANCE_COUNT` | count       | `disturbances`      | —          |

Stage durations are ms→minutes (`÷ 60000`). One row per stage per night
(same pattern as Apple Health). Percentage / respiratory / disturbance-count
fields are optional. `disturbance_count` (v1.12.8) is a per-night tally — a
plain integer, stored as-is.

A record with `nap: true` maps to its five `SLEEP_DURATION` rows only, keyed
`<sleep_id>:nap:seg:<tag>` and `<sleep_id>:nap:sleep_in_bed`; the night
scores below the stage rows are not written for it. Every stage row's id
starts with the sleep id, and the night reader keeps each WHOOP sleep a
session of its own by that id (`src/lib/sleep/session-mark.ts`).

`SLEEP_DEBT` is the debt component of the night's need on a row of its own,
written for main sleeps only. The sleep-debt figure on the sleep page, the
dashboard summary and the Coach snapshot is this row when WHOOP stands above
`COMPUTED` on the user's `sleepDebt` source ladder and the row is no older
than 36 hours; otherwise it is HealthLog's own rolling balance. The other
three components (baseline, strain, nap) are not stored on their own.

## Cycle (`/v2/cycle`) — on the day the cycle covers

A cycle runs from one sleep onset to the next, so its `start` usually falls on
the evening before the day it covers. A closed cycle's rows stand twelve hours
past the start (`cycleMeasuredAt`), which is on the day the WHOOP app shows that
strain under for any bedtime between noon and noon, before or after midnight,
and is distinct per cycle. The open cycle, today's, stands at the sync time,
held no earlier than the first instant of its day and no later than
`start + 12 h`, so it is never in the future once its day has begun and
readers bounded by "now" see today's strain. Each sync moves it forward
through the externalId overwrite until it reaches `start + 12 h`.

| Source field                     | MeasurementType         | Unit  | fieldTag     | Note                                                                                                                                                                                                                                                                                 |
| -------------------------------- | ----------------------- | ----- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cycle.score.strain`             | `DAY_STRAIN`            | score | `day_strain` | 0–21 WHOOP scale. Distinct from the COMPUTED `STRAIN_SCORE` (0–100 TRIMP proxy).                                                                                                                                                                                                     |
| `cycle.score.kilojoule`          | `ENERGY_EXPENDITURE_KJ` | kJ    | `energy_kj`  | Native kJ — NOT converted to kcal (the workout path converts).                                                                                                                                                                                                                       |
| `cycle.score.average_heart_rate` | `AVERAGE_HEART_RATE`    | bpm   | `avg_hr`     | v1.12.8 — the day's whole-cycle average HR. Fetched but dropped before v1.12.8; now mapped. Distinct from spot `PULSE` / `RESTING_HEART_RATE` / `WALKING_HEART_RATE_AVERAGE`.                                                                                                        |
| `cycle.score.max_heart_rate`     | `MAX_HEART_RATE`        | bpm   | `max_hr`     | v1.12.8 — the day's whole-cycle peak HR. Fetched but dropped before v1.12.8; now mapped.                                                                                                                                                                                             |
| `cycle.step_count`               | `ACTIVITY_STEPS`        | steps | `steps`      | The cycle's step total (API field since 2026-09-23, scope `read:cycles`). One row per cycle, overwritten in place while the open cycle counts up. WHOOP stands last on the default `steps` ladder, so a day another source counted keeps that source's total. `null` writes nothing. |

## Workout (`/v2/activity/workout`) — into `Workout`, not `Measurement`

| Source field                                                                | Destination                                                                                     | Unit  | Note                                                                                                                                                                                                       |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workout.sport_id` / `workout.sport_name`                                   | `Workout.sportType`                                                                             | —     | Canonical `WorkoutSportType` via `mapWhoopSportType()` (`sport-map.ts`) — see below. Raw values also kept in `Workout.metadata` (`whoopSportId` / `whoopSportName`).                                       |
| `workout.score.strain`                                                      | `Workout.metadata.whoopWorkoutStrain` (`WORKOUT_STRAIN` type exists for the rare detached case) | score | Tied to the workout row so a phantom strain row never survives workout dedup. Read as `performance.strain` on the workout detail, and carried onto the canonical row when another source wins the session. |
| `workout.score.kilojoule`                                                   | `Workout.totalEnergyKcal`                                                                       | kcal  | kJ→kcal (`÷ 4.184`).                                                                                                                                                                                       |
| `workout.score.{zone_durations,percent_recorded,distance_meter,altitude_*}` | `Workout.metadata`                                                                              | —     | HR-zone durations + recording quality + altitude.                                                                                                                                                          |

Workout ingest + dedup lands in W3/W6 (the E-slice); this module only owns the
fetch + the score→energy conversion factor (`KJ_TO_KCAL`).

### Sport mapping (`sport-map.ts`)

WHOOP's `sport_id` (int, documented as retired past 2025-09-01) and
`sport_name` (string, its replacement) both resolve to a canonical
`WorkoutSportType` via `WHOOP_SPORT_TABLE` in `sport-map.ts` — ~120 entries
sourced from WHOOP's public Workout-object reference
(https://developer.whoop.com/docs/developing/user-data/workout/). `sport_id`
is preferred when present (exact key, no normalisation guess); `sport_name`
is normalised (lowercased, non-alphanumeric runs collapsed to `_`) before the
fallback lookup. Anything neither table recognises resolves to `"other"` —
the mapper never emits a `whoop_sport_<n>` placeholder. The one-shot backfill
at `prisma/migrations/0247_backfill_whoop_workout_sport` re-derives every
pre-existing WHOOP `Workout` row from the same table so the historical data
and the live mapper never drift apart.

## Body / profile (single objects, no pagination)

Ingested by `sync-body.ts` (`syncUserBody`), wired into the `syncUserWhoop`
loop + the backfill. The body endpoint is a single object, not a paginated
collection.

`body.weight_kilogram` is not imported. It is a self-reported profile value,
not a reading, and stored as a `WEIGHT` row it kept surfacing as the newest
weight whatever a scale said. The sync removes the row earlier versions wrote
under `whoop:body:weight` and stores nothing in its place.

| Source field          | Destination                    | Unit | Note                                                                                                                                            |
| --------------------- | ------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `body.max_heart_rate` | `WhoopConnection.maxHeartRate` | bpm  | Profile constant — stored on the connection, not a `Measurement`. Read by `resolveHrMax` for the effort zones in place of the age estimate.     |
| `body.height_meter`   | `User.heightCm`                | cm   | Profile seed (m→cm). Written ONLY when `User.heightCm` is currently null — never overwrites a user-set height, never minted as a `Measurement`. |

## Blood pressure — watch-only

Blood pressure is API-invisible: the WHOOP public developer API (v2) exposes no
BP field, endpoint, or scope. WHOOP's Blood Pressure Insights are WHOOP MG
hardware + WHOOP Life membership + cuff-calibrated and live only in the WHOOP
app. No server-side code. If WHOOP ever ships an API surface it reuses the
existing `BLOOD_PRESSURE_SYS` / `BLOOD_PRESSURE_DIA` types — no new enum, no
migration. Re-check developer.whoop.com/docs/api-changelog periodically.
