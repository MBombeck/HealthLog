# Data import

HealthLog has these ways to bring data in, all reachable from
**Settings > Export & import**:

1. An **Apple Health `export.zip`** upload — the full archive from the
   iPhone Health app, parsed server-side. See
   [`apple-health.md`](./apple-health.md) for the end-to-end walkthrough,
   the HealthKit type mapping, and the streaming / idempotency model.
2. A **generic JSON import** — a small, explicit payload of measurements
   and mood entries, useful for restoring a partial export or migrating
   from another tracker. This page documents that format.
3. A **CSV import** — one measurement per row, for a spreadsheet or a
   meter / sensor export. Documented in section 3 below.
4. A **medication dose-history import** — its own card in the same
   panel, posting to `POST /api/medications/intake/dose-history-import`
   with its own `?dryRun=1` preview.
5. **Activity files (FIT)**: workouts as a watch or bike computer recorded
   them, with their heart-rate curve. Documented in section 4 below.
6. A **Gadgetbridge database** — steps, heart rate, SpO2, sleep and weight
   from the Android companion app without a vendor cloud. See
   [`gadgetbridge.md`](./gadgetbridge.md).
7. A **patient record as a FHIR R4 Bundle** — lab results, vital signs,
   conditions, vaccinations, medications and visits from a patient portal.
   See [`fhir-bundle-import.md`](./fhir-bundle-import.md).
8. A **Health Connect export**, uploaded or fetched on a schedule from a
   WebDAV or Nextcloud folder. See [`health-connect.md`](./health-connect.md).
9. An **openScale CSV export** — weight and body composition from the
   Android scale app, through the CSV row. Documented under
   [openScale export](#openscale-export) below.
10. A **Daylio CSV export**: mood entries with their activities, scales
    and notes, on its own card. Documented under
    [Daylio export](#daylio-export) below.
11. **Lab results or a list of medications from a spreadsheet**, with your
    own columns. Documented under
    [Lab results and medications](#lab-results-and-medications-from-a-spreadsheet)
    below.

All paths skip rows that already exist, so re-running an import is
safe — it merges rather than duplicating.

Documents (letters, lab reports, scans) from Paperless-ngx or Papra come in
through a document token and an import script instead; see
[`document-import.md`](./document-import.md).

Every import reports what it actually wrote. A file where nothing was
written is shown as a failure, a file where some rows landed and some
were refused is shown as a partial result, and the refused rows are
grouped by reason so one bad column reads as one line rather than a
scroll.

## 1. Apple Health `export.zip`

On the iPhone: **Health app > profile picture > Export All Health
Data**, then move the resulting `export.zip` somewhere you can reach
from a browser. In HealthLog open **Settings > Export & import** and drop
the archive onto the Apple Health control (or click to pick it). The
upload streams to the server — a multi-gigabyte archive never buffers in
the browser — and a background job parses it while a progress indicator
polls for the imported / skipped counts.

Re-uploading the same archive resolves to the same job by content hash,
so it merges instead of creating duplicates. ECG CSVs and the lab
results among the Health Records are imported too (lab results land in
Labs, matched to your markers); see
[`apple-health.md`](./apple-health.md) for the details and the full
type mapping.

## 2. Generic JSON import

`POST /api/import` accepts a single JSON object with two optional
arrays:

```json
{
  "measurements": [/* … */],
  "moodEntries": [/* … */]
}
```

Each array holds at most **10 000** entries and the file at most 16 MB.
The endpoint is rate-limited to **5 imports per hour per account** by default; an operator can change that with `IMPORT_RATE_LIMIT_PER_HOUR` (1 to 1000).
An existing reading (same type and timestamp) is skipped and counted under
`skipped` in the response. An entry that carries an `externalId` updates the
row an earlier import wrote under it instead.

The app's own files go straight in: the JSON export (**Export > JSON**,
read inside its `data` envelope) and the portable full backup. Every field
either file writes for a reading or a mood entry comes back, apart from
the row ids, the source (every imported row is stored as `IMPORT`) and the
sync bookkeeping of the account the file came from. An empty field, `null`
in the backup and `""` in the export, reads as absent, a backup's deletion
records are skipped and counted, and a reading in a display unit (lb, °F,
mmol/L) is converted to the stored one.

A mood entry's tags and rated factors are linked by key. A full backup
also carries the account's own tags, rated factors and tag groups, and the
import brings them along: a tag the importing account already has is used
as it is, and one it lacks is created, up to 500 custom tags and 12 groups in
the account. A file that would go past either is refused before anything is
written. The account's own tag is never overwritten: when
the file names it differently, the account's name stays and the response
lists the key in `keptMoodTagKeys` (`keptMoodCategoryKeys` for a group).
Moving a file between two accounts of one server works too; the tags come
over under keys of their own. A key the account cannot resolve at all is
dropped from that entry and named in `droppedTagKeys` or
`droppedFactorKeys`, and the rest of the entry lands.

### Measurement entry

| Field                  | Required | Type   | Notes                                                                                                                                                           |
| ---------------------- | -------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                 | yes      | enum   | One of the `MeasurementType` values in the table below.                                                                                                         |
| `value`                | yes      | number | Plausibility-checked per type; out-of-range values are rejected.                                                                                                |
| `unit`                 | yes      | string | The unit from the table, spelled as there. `lb`, `in`, `°F` and `mmol/L` are converted as in the CSV import.                                                    |
| `measuredAt`           | yes      | string | ISO-8601 datetime, e.g. `2026-05-01T08:00:00.000Z`.                                                                                                             |
| `source`               | no       | string | Free-text origin label, not stored. Imported rows are tagged `IMPORT` server-side regardless.                                                                   |
| `notes`                | no       | string | Optional free text.                                                                                                                                             |
| `glucoseContext`       | no       | enum   | Only for `BLOOD_GLUCOSE`. See [Glucose context](#glucose-context).                                                                                              |
| `valueMin`             | no       | number | Lower bound of a range reading, such as an hourly heart-rate statistic. Not above `valueMax`.                                                                   |
| `valueMax`             | no       | number | Upper bound of a range reading.                                                                                                                                 |
| `sleepStage`           | no       | enum   | A sleep row's stage: `IN_BED`, `ASLEEP`, `AWAKE`, `CORE`, `DEEP` or `REM`.                                                                                      |
| `rhythmClassification` | no       | enum   | The device's verdict on an ECG, a rhythm alert or a steadiness reading.                                                                                         |
| `deviceType`           | no       | string | The writer of the reading (watch, phone), 1–32 chars.                                                                                                           |
| `recordingMethod`      | no       | enum   | How the reading came about: `ACTIVE`, `AUTOMATIC` or `MANUAL`.                                                                                                  |
| `timeZone`             | no       | string | The IANA zone the reading was taken in. A name the server does not know is left out.                                                                            |
| `externalId`           | no       | string | A source-stable id (1–120 chars). When present, a re-import upserts on `(user, type, source, externalId)` so an edit upstream is reflected rather than skipped. |

### Glucose context

`glucoseContext` is one of `FASTING`, `POSTPRANDIAL`, `RANDOM`,
`BEDTIME`, and it is genuinely optional on a `BLOOD_GLUCOSE` row. Leave
it out (JSON) or leave the cell blank (CSV) and the reading is stored
with no context.

That is the normal case for a continuous sensor or meter export, which
records a value and a timestamp per reading and classifies nothing. A
reading with no context still counts everywhere a reading counts: the
chart, the all-time summary, and the trailing-30-day clinical panel
(time in range, GMI, CV%, estimated A1c) are all context-agnostic. It is
left out only of the per-context breakdowns — the doctor report's
fasting / post-meal rows, the matching FHIR observations, the per-context
targets — because no classification was recorded and none is invented.

Setting the column on any type other than `BLOOD_GLUCOSE` is rejected.
Setting it to a value outside the four above is rejected. Entering a
reading by hand in the app still asks for a context, because at that
moment you know it.

### Mood entry

| Field            | Required | Type    | Notes                                                                                                                                                     |
| ---------------- | -------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `date`           | yes      | string  | `YYYY-MM-DD`.                                                                                                                                             |
| `mood`           | yes      | enum    | One of `SUPER_GUT`, `GUT`, `OKAY`, `SCHLECHT`, `LAUSIG`.                                                                                                  |
| `score`          | yes      | integer | `1`–`5`.                                                                                                                                                  |
| `tags`           | no       | string  | Comma-separated tags.                                                                                                                                     |
| `note`           | no       | string  | The entry's note, up to 500 chars.                                                                                                                        |
| `a1`–`a5`        | no       | integer | The five level-A values, `0`–`10`. Without `a1`, pleasantness is derived from `mood`.                                                                     |
| `loggedAt`       | no       | string  | ISO-8601 datetime; defaults to the start of the given `date` in the default timezone.                                                                     |
| `tz`             | no       | string  | The IANA zone `date` is anchored to.                                                                                                                      |
| `factors`        | no       | array   | Rated factors, `[{ "key": "…", "rating": 1–5 }]`; replace the entry's rated links.                                                                        |
| `structuredTags` | no       | array   | Ticked tags by key; replace the entry's tag links.                                                                                                        |
| `context`        | no       | object  | The day context (work, contacts, leisure, an event, a note), as the backup writes it; replaces the entry's context.                                       |
| `externalId`     | no       | string  | A source-stable id (1–120 chars). When present, a re-import upserts on `(user, source, externalId)` so an edit upstream is reflected rather than skipped. |

### `MeasurementType` values and canonical units

Storage is always in the canonical unit listed here; the UI converts for
display per the user's preference. Event-class types record a single
fired event (`value` is `1`) and are normally produced by a device, not
hand-authored.

| Type                             | Unit           | Note                                  |
| -------------------------------- | -------------- | ------------------------------------- |
| `WEIGHT`                         | `kg`           |                                       |
| `BLOOD_PRESSURE_SYS`             | `mmHg`         |                                       |
| `BLOOD_PRESSURE_DIA`             | `mmHg`         |                                       |
| `PULSE`                          | `bpm`          |                                       |
| `RESTING_HEART_RATE`             | `bpm`          |                                       |
| `WALKING_HEART_RATE_AVERAGE`     | `bpm`          |                                       |
| `AVERAGE_HEART_RATE`             | `bpm`          |                                       |
| `MAX_HEART_RATE`                 | `bpm`          |                                       |
| `CARDIO_RECOVERY`                | `bpm`          |                                       |
| `HEART_RATE_VARIABILITY`         | `ms`           | SDNN                                  |
| `HRV_RMSSD`                      | `ms`           | RMSSD                                 |
| `RESPIRATORY_RATE`               | `breaths/min`  |                                       |
| `OXYGEN_SATURATION`              | `%`            |                                       |
| `BLOOD_GLUCOSE`                  | `mg/dL`        |                                       |
| `BLOOD_KETONES`                  | `mmol/L`       |                                       |
| `INSULIN_DELIVERY`               | `IU`           |                                       |
| `FEV1`                           | `L`            |                                       |
| `FVC`                            | `L`            |                                       |
| `PEAK_EXPIRATORY_FLOW`           | `L/min`        |                                       |
| `INHALER_USAGE`                  | `count`        |                                       |
| `BODY_FAT`                       | `%`            |                                       |
| `FAT_MASS`                       | `kg`           |                                       |
| `FAT_FREE_MASS`                  | `kg`           |                                       |
| `LEAN_BODY_MASS`                 | `kg`           |                                       |
| `MUSCLE_MASS`                    | `kg`           |                                       |
| `BONE_MASS`                      | `kg`           |                                       |
| `TOTAL_BODY_WATER`               | `kg`           |                                       |
| `VISCERAL_FAT`                   | `rating`       | 0 to 30                               |
| `BODY_MASS_INDEX`                | `kg/m²`        |                                       |
| `BODY_TEMPERATURE`               | `celsius`      | core                                  |
| `SKIN_TEMPERATURE`               | `celsius`      | skin spot                             |
| `WRIST_TEMPERATURE`              | `celsius`      | overnight, at the wrist               |
| `SLEEP_DURATION`                 | `minutes`      |                                       |
| `SLEEP_NEED`                     | `minutes`      |                                       |
| `SLEEP_DEBT`                     | `minutes`      |                                       |
| `SLEEP_PERFORMANCE`              | `%`            |                                       |
| `SLEEP_EFFICIENCY`               | `%`            |                                       |
| `SLEEP_CONSISTENCY`              | `%`            |                                       |
| `SLEEP_DISTURBANCE_COUNT`        | `count`        |                                       |
| `BREATHING_DISTURBANCES`         | `count`        |                                       |
| `PAP_USAGE`                      | `minutes`      |                                       |
| `PAP_AHI`                        | `events/h`     |                                       |
| `PAP_LEAK`                       | `L/min`        |                                       |
| `PAP_PRESSURE`                   | `cmH2O`        |                                       |
| `ACTIVITY_STEPS`                 | `steps`        |                                       |
| `FLIGHTS_CLIMBED`                | `flights`      |                                       |
| `WALKING_RUNNING_DISTANCE`       | `m`            |                                       |
| `SIX_MINUTE_WALK_DISTANCE`       | `m`            |                                       |
| `WALKING_STEP_LENGTH`            | `m`            |                                       |
| `WALKING_SPEED`                  | `m/s`          |                                       |
| `STAIR_ASCENT_SPEED`             | `m/s`          |                                       |
| `STAIR_DESCENT_SPEED`            | `m/s`          |                                       |
| `WALKING_STEADINESS`             | `%`            |                                       |
| `WALKING_ASYMMETRY`              | `%`            |                                       |
| `WALKING_DOUBLE_SUPPORT`         | `%`            |                                       |
| `ACTIVE_ENERGY_BURNED`           | `kcal`         |                                       |
| `BASAL_ENERGY_BURNED`            | `kcal`         |                                       |
| `WORKOUT_EFFORT_SCORE`           | `score`        | 0 to 10                               |
| `ESTIMATED_WORKOUT_EFFORT_SCORE` | `score`        | 0 to 10                               |
| `PHYSICAL_EFFORT`                | `kcal/(hr·kg)` |                                       |
| `ENERGY_EXPENDITURE_KJ`          | `kJ`           |                                       |
| `VO2_MAX`                        | `mL/(kg·min)`  |                                       |
| `PULSE_WAVE_VELOCITY`            | `m/s`          |                                       |
| `VASCULAR_AGE`                   | `years`        |                                       |
| `FALL_COUNT`                     | `count`        |                                       |
| `AUDIO_EXPOSURE_ENV`             | `dBA`          |                                       |
| `AUDIO_EXPOSURE_HEADPHONE`       | `dBA`          |                                       |
| `TIME_IN_DAYLIGHT`               | `minutes`      |                                       |
| `RECOVERY_SCORE`                 | `score`        | 0 to 100                              |
| `STRESS_SCORE`                   | `score`        | 0 to 100                              |
| `STRAIN_SCORE`                   | `score`        | 0 to 100                              |
| `DAY_STRAIN`                     | `score`        | 0 to 21                               |
| `WORKOUT_STRAIN`                 | `score`        | 0 to 21                               |
| `AUDIO_EXPOSURE_EVENT`           | `count`        |                                       |
| `IRREGULAR_RHYTHM_NOTIFICATION`  | `event`        |                                       |
| `HIGH_HEART_RATE_EVENT`          | `event`        |                                       |
| `LOW_HEART_RATE_EVENT`           | `event`        |                                       |
| `WALKING_STEADINESS_EVENT`       | `event`        |                                       |
| `BREATHING_DISTURBANCE_EVENT`    | `event`        |                                       |
| `HYPERTENSION_EVENT`             | `event`        |                                       |
| `LOW_CARDIO_FITNESS_EVENT`       | `event`        |                                       |
| `MENOPAUSAL_STATE`               | `state`        | 1 to 3                                |
| `BLEEDING_AFTER_MENOPAUSE`       | `flow`         | 1 to 5                                |
| `ANS_CHARGE`                     | `score`        | -100 to 100                           |
| `CARDIO_LOAD`                    | `score`        |                                       |
| `SLEEP_SCORE`                    | `score`        | 0 to 100                              |
| `BODY_TEMPERATURE_DEVIATION`     | `celsius`      | offset from your usual night, -5 to 5 |
| `RESILIENCE`                     | `level`        | 1 to 5                                |
| `PHQ9_SCORE`                     | `score`        | 0 to 27                               |
| `GAD7_SCORE`                     | `score`        | 0 to 21                               |
| `GRIP_STRENGTH`                  | `kg`           |                                       |
| `PAIN_NRS`                       | `score`        | 0 to 10                               |
| `WAIST_CIRCUMFERENCE`            | `cm`           |                                       |
| `WAIST_TO_HEIGHT`                | `ratio`        | 0.2 to 1.5                            |
| `WHO5_SCORE`                     | `score`        | 0 to 100                              |
| `SCI_SCORE`                      | `score`        | 0 to 32                               |
| `EXERCISE_MINUTES`               | `minutes`      |                                       |
| `STAND_MINUTES`                  | `minutes`      |                                       |
| `STAND_HOURS`                    | `hours`        |                                       |
| `MINDFUL_MINUTES`                | `minutes`      |                                       |
| `STATE_OF_MIND_VALENCE`          | `valence`      | -1 to 1                               |
| `AFIB_BURDEN`                    | `%`            |                                       |
| `INDOOR_CO2`                     | `ppm`          |                                       |
| `INDOOR_TEMPERATURE`             | `celsius`      |                                       |
| `INDOOR_HUMIDITY`                | `%`            |                                       |
| `BODY_BATTERY`                   | `score`        | 0 to 100                              |
| `STRESS_LEVEL`                   | `score`        | 0 to 100                              |
| `TRAINING_READINESS`             | `score`        | 0 to 100                              |
| `ACUTE_TRAINING_LOAD`            | `load`         |                                       |
| `CYCLING_DISTANCE`               | `m`            |                                       |
| `ROWING_DISTANCE`                | `m`            |                                       |
| `ROWING_SPEED`                   | `m/s`          |                                       |
| `RUNNING_SPEED`                  | `m/s`          |                                       |
| `RUNNING_POWER`                  | `W`            |                                       |
| `RUNNING_GROUND_CONTACT_TIME`    | `ms`           |                                       |
| `RUNNING_VERTICAL_OSCILLATION`   | `cm`           |                                       |
| `RUNNING_STRIDE_LENGTH`          | `m`            |                                       |
| `WHEELCHAIR_PUSHES`              | `count`        |                                       |
| `WHEELCHAIR_DISTANCE`            | `m`            |                                       |
| `EXTRACELLULAR_WATER`            | `kg`           |                                       |
| `INTRACELLULAR_WATER`            | `kg`           |                                       |
| `NERVE_RESPONSE_SCORE`           | `score`        | 0 to 100                              |
| `MODERATE_ACTIVITY_MINUTES`      | `minutes`      |                                       |
| `VIGOROUS_ACTIVITY_MINUTES`      | `minutes`      |                                       |
| `SCREEN_TIME`                    | `minutes`      |                                       |
| `SCREEN_TIME_EVENING`            | `minutes`      |                                       |
| `PHONE_UNLOCKS`                  | `count`        |                                       |

The list is complete. One type is left out on purpose:
`SLEEP_QUALITY_SELF`, your own rating of a night, is written by the sleep
page and by the app's own export files only.

### Worked example

The **Download example** button in **Settings > Export & import** mints
exactly this payload, which is a valid import body:

```json
{
  "measurements": [
    {
      "type": "WEIGHT",
      "value": 80.5,
      "unit": "kg",
      "measuredAt": "2026-05-01T08:00:00.000Z",
      "source": "manual",
      "notes": "morning"
    },
    {
      "type": "BLOOD_PRESSURE_SYS",
      "value": 120,
      "unit": "mmHg",
      "measuredAt": "2026-05-01T08:05:00.000Z"
    },
    {
      "type": "BLOOD_PRESSURE_DIA",
      "value": 80,
      "unit": "mmHg",
      "measuredAt": "2026-05-01T08:05:00.000Z"
    }
  ],
  "moodEntries": [
    {
      "date": "2026-05-01",
      "mood": "GUT",
      "score": 4,
      "tags": "work,exercise"
    }
  ]
}
```

The response is a count envelope:

```json
{
  "data": { "measurements": 3, "moodEntries": 1, "skipped": 0 }
}
```

## 3. CSV import

`POST /api/import/csv` takes the raw file as `text/csv` — one measurement
per row, no JSON wrapper. The **CSV file** control in
**Settings > Export & import** posts to it, and **Download example**
mints a file with the right header.

A header row is required; column order does not matter and header
matching is case-insensitive.

| Column           | Required | Notes                                                                                                                                                                                            |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`           | yes      | A `MeasurementType` from the table above.                                                                                                                                                        |
| `value`          | yes      | A number, in the row's `unit`.                                                                                                                                                                   |
| `unit`           | yes      | The unit from the table above, spelled as there (upper or lower case), or a recognised alias: `mmol/L` to `mg/dL`, `lb` to `kg`, `in` to `cm`, `°F` to `°C`.                                     |
| `measuredAt`     | yes      | ISO-8601 **with an explicit offset** (`Z` or `±HH:MM`, and `±HHMM` is accepted). No offset, no import.                                                                                           |
| `glucoseContext` | no       | Only for `BLOOD_GLUCOSE`; blank means no context. See [Glucose context](#glucose-context).                                                                                                       |
| `notes`          | no       | Free text, up to 200 characters.                                                                                                                                                                 |
| `externalId`     | no       | A source-stable id. With it, a re-upload updates the same row even when the value changed; without it, an identical re-upload is skipped via the natural key `(user, type, measuredAt, source)`. |
| `source`         | no       | Written by HealthLog's own measurement export. A row without an `externalId` whose type, time, value, unit and source all equal a reading you have is skipped; the source itself is not stored.  |

A sensor export therefore needs no glucose column at all:

```csv
type,value,unit,measuredAt,glucoseContext,notes,externalId
BLOOD_GLUCOSE,5.3,mmol/L,2024-04-03T13:15:00+1100,,,sensor-1
BLOOD_GLUCOSE,5.9,mmol/L,2024-04-03T13:30:00+1100,,,sensor-2
```

Limits: 16 MB per upload, 10 000 valid rows per import, 5 imports per
hour by default (shared with the JSON import; the operator sets it with
`IMPORT_RATE_LIMIT_PER_HOUR`). `?dryRun=1` validates and previews
without writing anything — the **Preview** button uses it.

The response carries per-row outcomes alongside the counts, and the card
renders the counts, not the status code: rows written and none skipped is
a success, a mixed result is a warning, and nothing written is a failure
with the reasons grouped by count. A value outside its metric's range is
refused with the range and its unit (`Weight: expected 1 to 500 kg`), so a
column in the wrong unit, percent for kilograms or pounds for kilograms,
shows as that.

### Lab results and medications from a spreadsheet

The **Lab results and medications from a spreadsheet** card takes a CSV
of lab results or of medications. You pick which column holds what,
**Check file** runs the whole file without writing anything and lists every
refused row with its line number and reason, and the import starts only
after that. **Download template** gives a file with the expected columns.
Lab results go to `POST /api/import/labs-csv`, medications to
`POST /api/import/medications-csv`; `?dryRun=1` is the check.

A medication row maps name, dose, daily intake times, as-needed, and a
start and end date. Two rules to know before you fill the file:

- **Every row needs either a time or as-needed set to `yes`.** A
  scheduled medication without a time is refused (`missing_times`), and a
  row with both is refused too. Several times go in one cell, separated by
  a space, comma, semicolon or `|` (`08:00 20:00`).
- **Everything else starts at its default.** After the import, open each
  medication where these matter and set them by hand: type (Other), route
  (Oral), pack size (none), tablets or units per dose (1), and how often
  you take it (every day). Reminders stay off unless you tick **Turn reminders on for
  imported medications**. Intake history is not part
  of this import; the **Medication dose history** card adds it.

A medication whose end date has already passed lands as an ended course,
the same as one ended with **End medication**: nothing falls due, nothing is
reminded and nothing counts against adherence. Intake tracking stays on,
so doses from that course can still be recorded later.

### openScale export

The **CSV file** row takes the CSV file openScale exports too, from
openScale 3 (`DATE`, `TIME` and one upper-case column per measurement) or
openScale 2 (`dateTime` and lower-case columns). It knows the file by its
header and sends it to `POST /api/import/openscale-csv`. **Preview** runs the
whole file without writing and lists what each column becomes; **Import**
writes it. Times are read in the account's zone unless `timezone` names
another. A file a spreadsheet
saved again with semicolons, decimal commas and dates such as `01.07.2025` is
read too. Slashed dates (`7/1/2025`) take the order the column shows: one
date such as `7/15/2025` settles it for the whole file. Where none does, your
date format setting decides; a column that shows both orders is refused.

| openScale column   | Imported as                                   |
| ------------------ | --------------------------------------------- |
| `WEIGHT`           | Weight, kg                                    |
| `BMI`              | BMI                                           |
| `BODY_FAT` / `fat` | Body fat, %                                   |
| `WATER`            | Body water, kg (percent of the row's weight)  |
| `MUSCLE`           | Muscle mass, kg (percent of the row's weight) |
| `LBM` / `lbw`      | Lean body mass, kg                            |
| `BONE`             | Bone mass, kg                                 |
| `VISCERAL_FAT`     | Visceral fat                                  |
| `WAIST`            | Waist circumference, cm                       |
| `WHTR`             | Waist-to-height ratio                         |
| `HEART_RATE`       | Pulse                                         |

The units are openScale's defaults. If you switched a unit in openScale
(weight in lb, body fat in kg), switch it back before exporting.

Not imported, and listed as such on the check:

- **BMR, TDEE and caliper fat.** openScale computes these from a formula;
  they are not measurements.
- **Columns no metric holds**, such as hips, chest, impedance or WHR.

Importing the same export again, or a later one that repeats older
weigh-ins, adds only what is new, even after a move to another time zone. A weigh-in another source already
brought in (the same metric within a minute, the same value) is not
stored twice.

New weigh-ins can come by themselves, without an export: see
[`openscale.md`](./openscale.md).

### Daylio export

The **Daylio (CSV)** row takes the CSV file Daylio exports (`full_date`,
`time`, `mood`, `activities`, `scales`, `note_title`, `note`) and sends it to
`POST /api/import/daylio-csv`. It needs the mood module. **Check file** reads
the whole file without writing and lists every mood name in it, the tags and
custom metrics the import would create, and every refused row; the import
starts only after that. Times are read in the account's zone unless
`timezone` names another, and the date
order (`2025-07-01`, `01.07.2025` or `7/1/2025`) is picked on the sheet.

| Daylio              | Imported as                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------- |
| Mood                | The mood entry, on the 1 to 5 scale                                                       |
| Each activity       | A mood tag: the one you pick on the check, else your tag of the same name, else a new one |
| Each scale          | A value of one custom metric per scale name                                               |
| Note title and note | The entry's note, up to 500 characters                                                    |

- **Moods.** Daylio's five default names (`rad`, `good`, `meh`, `bad`,
  `awful`, and their German counterparts) and HealthLog's own mood words
  are known. A renamed or added mood is not guessed: assign it under
  **Which mood is which**, or its rows are refused.
- **Scales.** A rating (`Pain: Mild 2/5`) becomes the value on a metric with
  the unit `/5`, a duration (`Sleep: 7:30`) a value in minutes, a number a
  value without a unit. A `pain 8/10` among the activities is read as a
  rating too.
- **Tags.** A file whose new tags would take the account past 500 own tags
  is refused before anything is written; map some activities to tags you
  have.

The export has no row id, so an entry is known by its date and minute.
Importing the same export again, or a later one that repeats older entries,
adds only what is new; an entry deleted in HealthLog since stays deleted.
At most 20,000 rows per file.

## 4. Activity files (FIT)

Watches and bike computers record each workout as a FIT file: Garmin,
Wahoo, Coros, Polar, Suunto, Zwift and most others. The **Activity file
(FIT)** card in **Settings > Export & import** takes up to 100 such
files at once and sends them one after the other to `POST /api/import/fit`;
a background job reads each while the card shows its progress, and the result stays on the card after
a reload (`GET /api/import/fit/status`).

Accepted files, up to 10 MB each:

- a bare `.fit` file;
- a gzipped `.fit.gz`, as Strava's "Export original" returns for some
  uploads;
- the ZIP Garmin Connect's **Export original** writes (open the activity on
  the website, the gear menu, **Export original**). Upload it as it is; it
  must hold exactly one `.fit` file.

What a file becomes:

| FIT                                          | HealthLog                                                                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Each session (one per sport in a multisport) | One workout: sport, start, end, distance, energy, average and peak heart rate, climb, pause time                                                                                           |
| The record stream (usually once a second)    | The workout's series: heart rate, speed, power and cadence, shown as the heart-rate chart on the workout                                                                                   |
| The positions in the records                 | The GPS track, only when **Workout routes** is switched on in the privacy settings, stored encrypted                                                                                       |
| Laps, power and cadence averages, the device | Kept as the workout's details                                                                                                                                                              |
| The watch's own figures for the session      | Shown on the workout: aerobic and anaerobic training effect, training load, recovery time, sweat loss, average power, vertical oscillation, ground contact time and its left/right balance |

The series is capped at 30 000 points. A longer session (a day-long
race at one record a second) is averaged down evenly so its shape stays.
Beat-to-beat (R-R) intervals, developer fields from Connect IQ apps, and
the device's serial number are not stored. A virtual ride or run (Zwift
and other trainer apps) never keeps a track: its coordinates are invented.

**Nothing arrives twice.** A session that is already here from another
source, the same sport starting within the duplicate window that the
workout list uses, is not stored again: the stored workout gains the
file's heart-rate curve (and track) when it had none. So a run synced from
Garmin, Apple Health or Strava and then imported from its file stays one
workout. New workouts carry the source `IMPORT`, and importing the same
file again, bare or zipped, changes nothing.

**Refused files.** The card says why a file was turned away: not a FIT,
gzip or ZIP file; a ZIP with no or several `.fit` files; a file whose
checksum does not match (damaged on the way, export it again); a FIT file
that is not an activity (a course or a daily monitoring file); or a file
holding far more messages than any activity (a structural limit checked
before the file is decoded).

The file is deleted from the server as soon as the import ends. Five
uploads a minute per account; one import of any kind runs at a time.

## Converting a spreadsheet into the import JSON

Measurements go through the CSV import above, and a Daylio export has its own
card. A mood history from anywhere else goes through the JSON payload.

A spreadsheet export is the most common starting point. The shape is
small enough to convert by hand for a few rows, or with a one-off script
for many. The steps are the same either way:

1. **One CSV per concept.** Keep measurements and mood in separate
   sheets — they map to the two arrays. A blood-pressure reading is two
   measurement rows (`BLOOD_PRESSURE_SYS` and `BLOOD_PRESSURE_DIA`) that
   share a `measuredAt`.
2. **Pick the `type`.** Map each CSV column to a `MeasurementType` from
   the table above. A "Weight (kg)" column becomes `type: "WEIGHT"`,
   `unit: "kg"`.
3. **Normalise the unit.** Convert each value into the canonical unit
   before writing it — e.g. pounds > kg, hours of sleep > minutes,
   `mmol/L` glucose > `mg/dL`. The importer rejects values outside the
   plausible range for the type, which catches most unit mistakes.
4. **Format the timestamp.** Turn the CSV date/time column into an
   ISO-8601 `measuredAt` (mood uses a `YYYY-MM-DD` `date`). Include the
   timezone offset (`Z` for UTC) so the reading lands on the right day.
5. **Emit the two arrays.** Collect the rows into `measurements` and
   `moodEntries` as shown above and paste the result into the JSON
   import control, or upload it as a `.json` file. Keep each array under
   10 000 entries; split a larger history across runs (5 per hour by default).

Because the import is idempotent on the unique constraints, you can
re-run a corrected file over a partial one without creating duplicates.
