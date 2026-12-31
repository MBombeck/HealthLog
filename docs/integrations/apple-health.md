# Apple Health import

HealthLog accepts a full Apple Health `export.zip` upload and folds
the contents into the same timeline as every other ingest source.
The importer is streaming end-to-end — multi-gigabyte exports never
land in V8 heap — and idempotent on the upload's SHA-256 so
re-uploading the same archive merges instead of duplicating.

## What you need

- An iPhone with the Apple Health app and at least a few months of
  history (otherwise there is little to import).
- A HealthLog account on an instance you can reach from the device
  or from a workstation. The upload goes over your authenticated
  browser session — no separate API token to provision.
- Up to 1.5 GB of upload bandwidth. Apple's largest observed exports
  sit around 800 MB for a 10-year iCloud-synced account; the parser
  caps inbound bodies at 1.5 GB
  (`src/app/api/import/apple-health-export/route.ts:41`).

## 1. Generate `export.zip` on the iPhone

1. Open the **Health** app.
2. Tap the profile picture in the top-right.
3. Scroll to the bottom and tap **Export All Health Data**.
4. iOS spends a few minutes packaging the archive. When it finishes,
   share-sheet the resulting `export.zip` somewhere you can reach
   from your HealthLog instance — AirDrop to a workstation, save to
   iCloud Drive, send via email or any chat app you control.

The archive contains `apple_health_export/export.xml` (the canonical
record stream) plus a handful of auxiliary files (workout routes,
clinical records, electrocardiograms). The importer reads `export.xml`,
supported ECG CSVs under `apple_health_export/electrocardiograms/`,
workout routes (when the account keeps them) and the lab results among
the Health Records files under `apple_health_export/clinical-records/`;
other auxiliary files remain ignored. Large exports written as ZIP64 are
read in full.

## 2. Upload to HealthLog

Open **Settings > Export & import** in the app and drop the
`export.zip` onto the Apple Health upload control (or click to pick the
file). The browser streams the body directly to the server; nothing is
buffered into memory on either side. A progress indicator polls the
job until it reports the imported / skipped counts.

The endpoint is `POST /api/import/apple-health-export`. The handler:

1. Rate-limits to **five uploads per minute per user** to protect
   against a flood of multi-gigabyte uploads. Every file import
   shares this rule and the rest of the upload path
   (`src/lib/import/staged-upload.ts`).
2. Enforces the **1.5 GB cap** twice — once cheaply against the
   declared `Content-Length`, then a second time at the streaming
   sink so a missing/wrong header cannot bypass it. Both answer `413`
   with `errorCode` `import.file.too_large`.
3. Streams the body to a temp file at `/tmp/healthlog-apple-health-import-*`
   while computing a SHA-256 of the bytes inline.
4. Looks up any prior `ImportJob` row with the same `userId` +
   `uploadSha256`. **A re-upload of the same archive short-circuits to
   the previous job** instead of re-queueing — the response carries
   `idempotent: true` and the original `jobId`.
5. Otherwise creates a fresh `ImportJob` row in `queued`, enqueues
   the `apple-health-import` pg-boss job, and returns the new `jobId`.

The response body is `{ "jobId": "...", "status": "queued" }` with a
`202 Accepted`.

## 3. Poll the status endpoint

`GET /api/import/apple-health-export/{jobId}/status` returns the
canonical envelope:

```json
{
  "data": {
    "jobId": "clx123…",
    "status": "parsing",
    "startedAt": "2026-05-16T12:34:56.000Z",
    "completedAt": null,
    "uploadBytes": 412345678,
    "exportedAt": "2026-04-30T18:12:00.000Z",
    "progress": { "records_seen": 124000, "workouts_seen": 230 },
    "result": {
      "ecg": {
        "discovered": 2,
        "imported": 1,
        "updated": 0,
        "skipped": 0,
        "failed": 1
      }
    },
    "failureReason": null
  },
  "error": null
}
```

The lifecycle is `queued > unpacking > parsing > upserting > done`
with `failed` as a terminal-error branch
(`src/app/api/import/apple-health-export/[jobId]/status/route.ts:8-9`).
The iOS native client polls every two seconds while active and every
thirty seconds once the job is terminal; the web UI uses the same
cadence. Authorisation: only the job owner can read it. The admin
who kicked off an import via the admin variant can also read the row
they triggered.

## What gets imported

The parser folds four XML element types and supported auxiliary ECG
CSVs into the existing HealthLog schema (CHANGELOG v1.4.34):

| XML element        | Maps to                             | Notes                                                                                                                                                                                                                                                                          |
| ------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `<Record>`         | `Measurement` rows                  | One row per spot sample. Keyed by `HKMetadataKeyExternalUUID` when present, otherwise a deterministic `sample:<sha256-of-attributes>` fallback so re-imports stay idempotent.                                                                                                  |
| `<Workout>`        | `Workout` rows                      | Activity type + duration + energy + distance.                                                                                                                                                                                                                                  |
| `<Correlation>`    | `Measurement` rows                  | Compound samples like blood pressure (systolic + diastolic) explode into their per-metric children.                                                                                                                                                                            |
| `<ClinicalRecord>` | `LabResult` rows (lab results only) | Lab-result entries (`type="HKClinicalTypeIdentifierLabResultRecord"`, or `type="Observation"` in current exports): the referenced FHIR Observation (DSTU2 or R4) becomes a lab reading under source `APPLE_HEALTH`. Other clinical types and resources are counted as skipped. |
| ECG CSV            | `EcgRecording` rows                 | The source-provided waveform is encrypted before persistence; descriptors and the device's classification are stored without diagnostic inference.                                                                                                                             |

A workout the iPhone app already synced is not stored a second time. The
app keys a workout on its HealthKit id, which the export does not carry, so
the import looks for the app's row of the same session (same sport, start
and duration) and fills only what that row leaves empty: distance, energy,
heart rate and, when routes are kept, the GPS track. The app's row keeps its
id. A workout the app syncs after an export takes over the export's row the
same way. The import summary counts such a workout under `updated` and
again under `mergedIntoHealthKit`.

The HK quantity types that map to HealthLog metric types live in
`src/lib/measurements/apple-health-mapping.ts`. Anything outside the
mapped set (for example workout routes) is counted as unsupported and
not stored.

Heart-rate variability comes in two measures, and they stay two types.
`HeartRateVariabilitySDNN` becomes `HEART_RATE_VARIABILITY`;
`HeartRateVariabilityRMSSD`, which iOS and watchOS 27 added, becomes
`HRV_RMSSD`, the same type WHOOP, Oura and Polar write. RMSSD readings
up to 300 ms are accepted. When both arrive, the HRV page charts each on
its own and the Coach reads them apart, because one is not a stand-in for
the other.

Workout effort and physical effort are stored apart from energy, and the
logged score is stored apart from the watch's estimate.
`WorkoutEffortScore` (iOS 18, the rating you logged, 0–10) becomes
`WORKOUT_EFFORT_SCORE`. `EstimatedWorkoutEffortScore` (the watch's
estimate of that score) becomes `ESTIMATED_WORKOUT_EFFORT_SCORE`. A day
mean of one cannot blend the other. `PhysicalEffort` (iOS 17) is the
intensity of the effort in kilocalories per hour per kilogram, the same
family as METs, and becomes `PHYSICAL_EFFORT`. None of the three is added
to active or resting energy.

Cycling and rowing distance, rowing speed and the running dynamics come
in as their own types. `DistanceCycling` becomes `CYCLING_DISTANCE` and
`DistanceRowing` becomes `ROWING_DISTANCE`, both in metres and summed per
day like walking and running distance. `RowingSpeed` and `RunningSpeed`
(m/s), `RunningPower` (W), `RunningGroundContactTime` (ms),
`RunningVerticalOscillation` (cm) and `RunningStrideLength` (m) are
per-sample readings taken during a workout, so their day value is the
mean. A record in another unit, such as kilometres in an export from a
metric account, is converted on the way in. Cycling speed, power and
cadence, swimming, paddling and skiing stay on the deferred list.

Wheelchair activity comes in as two day totals. `PushCount` becomes
`WHEELCHAIR_PUSHES` (unit `count`) and `DistanceWheelchair` becomes
`WHEELCHAIR_DISTANCE` (metres). Both take the daily `stats:` overwrite like
steps: `stats:HKQuantityTypeIdentifierPushCount:<YYYY-MM-DD>` and
`stats:HKQuantityTypeIdentifierDistanceWheelchair:<YYYY-MM-DD>`. Health
Connect has a pushes record and no wheelchair distance, so the distance
comes from Apple Health only.

### Readings taken in another time zone

The app can send the time zone a sample was taken in (`timeZone`, HealthKit's
`HKMetadataKeyTimeZone`). A reading that carries one is placed on the local
day of that zone, and one without it on the day of your profile's zone, which
is what every older reading keeps meaning. So a night slept in New York on a
Berlin profile is filed under the New York wake day, and the night timeline
reads its clock in New York time. The sleep list and night view, the day
view, the measurement list's day groups and the daily charts follow this
rule. The cached long-range totals are kept per UTC day and are not moved by
it, and the pulse day mean, the intraday heart-rate chart and the Coach's
context still read the profile zone. A zone name the server cannot read is
dropped and the reading is kept.

### The app and device behind a reading

The iPhone app can name, per sample, the app that wrote it and the device
that took it, and say whether it was recorded or typed in. The measurement
list then reads "Apple Health, Withings · Withings Body+" instead of "Apple
Health, iPhone"; the CSV export and the FHIR observations carry the same
line. The name an app gives itself in Apple Health is never sent, because it
often holds a person's name, and the device id Apple puts behind its own
source is dropped before the reading is stored.

A reading stored before the app sent this learns it the next time the same
sample arrives. A part that is already known is never replaced, by a later
sync or by an `export.zip` import, whose records only carry the writing app's
version. Day totals and heart-rate means cover several apps at once and name
none.

A blood glucose reading taken after a meal keeps that as its context. One
marked "before meal" is stored without a context: just before a meal is not
fasting, which here means at least eight hours without food.

### An app HealthLog also reads directly

With Withings, Oura, Polar, WHOOP, Google Health (Fitbit) or Garmin
connected, the same reading can arrive twice: from the provider, and from the
provider's app through Apple Health. The iPhone app sends both, and the server
keeps one, reading by reading, only when it really holds the direct one. So an
integration that is disconnected, failing or missing one metric leaves no gap:
what the provider did not deliver stays the Apple Health reading.

A sample from such an app with the same value (as precisely as it is shown)
within two seconds of the direct reading is answered `duplicate`, and only the
direct one shows. When the phone was faster, the provider's reading replaces
the copy, so one stays in either order. The server keeps the replaced copy out
of sight. A copy stored before the app named its origin
goes when the phone sends it again with the origin. A note or meal time on the
copy moves to the direct reading; if that one already has another, both stay.
A blood pressure counts as one reading: both numbers match, or neither is left
out. A direct reading you deleted in HealthLog stays deleted: the phone's copy
is answered `deleted_in_healthlog`. When the direct reading goes because you
ignore its date range for the integration, or because the provider took it
back, the copy shows in its place at once, without the phone sending it again,
unless it was deleted in Apple Health or you ignore the range there too. Taking
the range away leaves that copy as the one that counts. Sleep, day totals, heart rate
and workouts are not matched this way; the source priority and the workout
duplicate check deal with those.

### Apple's workout zones

From iOS 27 a workout carries the heart-rate zones Apple computed for it:
three to nine, with their limits, the time in each, and whether iOS, you or
the recording app set them. The app sends them with the workout, and the
workout page shows them in its zone bar instead of the zones HealthLog
derives from the maximum heart rate, so both places show the same times. The
(i) beside the title says where they come from. A workout already stored
gains its zones when the app sends it again; nothing else about it changes. A
workout without Apple zones keeps HealthLog's. Zones the server cannot read
are left out; the workout is stored either way.

### ECG archive safety, privacy, and idempotency

ECG support is source-agnostic: if HealthKit includes a valid
`HKElectrocardiogram` CSV, HealthLog can import it regardless of which
compatible device originally wrote it. Archive member names are never
used as filesystem paths and ECGs are never extracted to plaintext
temporary files.

The auxiliary reader enforces limits before and during decompression:

- at most 200,000 archive members of any kind (the same ceiling for the
  ECG, workout-route and Health Records passes) and 2,000 ECG CSV members;
- at most 16 MiB per decompressed ECG CSV and 512 MiB across all ECG CSVs;
- at most a 200:1 declared compression ratio; and
- at most 2,000,000 waveform samples per recording.

Unsafe or duplicate paths and a malformed archive end the pass; so does
a running total over its limit. An ECG CSV that is encrypted, uses an
unsupported compression or breaks a per-file limit (including a
compressed size over the per-file limit, whatever the size metadata
says) fails on its own, and the other recordings are still read. The
per-file limits apply only to the files a pass reads: a large file of
another kind, or a route or Health Records file the export does not
reference, is skipped without being checked. Malformed timestamps or
samples are rejected per recording. An ECG failure is fail-soft: valid
`export.xml` measurements and workouts still commit, while the
terminal result reports only
`discovered/imported/updated/skipped/failed` ECG counts. It never
returns filenames, source labels, sample values, or raw parser errors.

Waveforms are converted to integer microvolts and encrypted with the
existing AES-256-GCM ECG codec before the transaction writes an
`EcgRecording` with `source=APPLE_HEALTH`. Stable identity is derived
from normalized recording content rather than the CSV filename, so a
renamed re-export updates the same user-scoped row while distinct
recordings and different users remain independent. Known Apple
device classifications are preserved as source-reported facts;
unknown or localized classifications are stored as `null`. HealthLog
does not inspect the waveform to infer AFib or make a diagnosis.

### Vital signs from Health Records

An app version after 1.8.0 can send the vital signs a clinic recorded to
`POST /api/labs/fhir-batch` (`recordType: "vital_sign"`); no released app
does yet, so nothing arrives before that update. The export import above
does not read them. HealthLog stores blood pressure, pulse, resting heart
rate, SpO2, respiratory rate, body temperature, weight and body fat as
measurements with the source Clinic, by LOINC code and UCUM unit. A height
fills an empty profile height, a BMI is left to HealthLog's own calculation,
and everything else is answered with the reason it was left out.

- **Counted once.** Every record is a reading of its own. A value you also
  typed in stands in the list twice, once as yours and once as the clinic's,
  and the day counts yours.
- **Corrections.** A corrected record replaces its earlier version, a
  withdrawn one is removed, and a reading you deleted stays deleted. A note
  you added stays, and so does a time you corrected.
- **What it counts for.** The clinic comes last in the source order. A day
  with a reading from anywhere else is read from that one; on a day without, the
  clinic's reading counts in charts, the health score and the blood pressure
  target, whose bands are the guideline's office ranges. The seven-day home
  blood pressure week never uses it, and it earns no badge.

### Lab results from Health Records

When the Health app holds lab results downloaded from a provider
(Health Records), `export.xml` lists each one as a `<ClinicalRecord>`
whose `resourceFilePath` names a FHIR JSON file under `clinical-records/`.
Older exports name the lab results by HealthKit type
(`type="HKClinicalTypeIdentifierLabResultRecord"`); current ones write the
FHIR resource type (`type="Observation"`, FHIR 4.0.1 or 1.0.2), and an entry
without a `type` is read by its file name (`Observation-….json`). Every
Observation is read; one that is not a lab result (a vital sign, a survey)
is skipped by its category below. Other resources (`DiagnosticReport`,
`Condition`, `MedicationRequest`, `Immunization`, `Patient`, …) are counted
as skipped clinical records.
After the `export.xml` rows are written, the importer reads those files
one at a time (at most 50,000 files, 2 MiB each, 256 MiB together) and
turns each final laboratory Observation into a lab reading:

- the name is the result's own text; a LOINC code matches it to the
  account's existing marker for the same analyte, and a reading in
  another unit is converted into the marker's unit with the printed
  value kept beside it;
- a result with a comparator (`<0.5 mg/L`) is kept as text, as printed;
- the report's own reference range is kept with the reading;
- a specific gravity, a pH or an INR sent as a number without a unit
  (known by its LOINC code) is kept as a plain number; any other number
  without a unit is refused;
- a panel header is not a reading, but its members carry its name;
- preliminary results, withdrawn results and other categories (vital
  signs, for instance) are skipped. A category counts as laboratory when
  its code, display or text contains "lab", whatever the spelling;
- a file over a size limit fails on its own; the other files are still
  read.

Each reading keeps an identity built from the issuing institution and
the record identifier (a digest, `lab_results.external_id`). Uploading
the archive again writes nothing new, a result deleted in HealthLog
stays deleted (also after its whole marker is deleted, after the
deleted reading is purged, and across a backup restore: the identity is
kept in `lab_result_import_keys`), and the iOS app sending the same result through
`POST /api/labs/fhir-batch` is recognised as the same reading. A
reading already entered by hand, scanned or imported from a CSV on the
same day with the same value is not written twice. The first stored
version of a result is the one kept: an amended result arriving under
the same identity is a duplicate, and a result later marked entered in
error or cancelled at the provider is skipped as withdrawn but does not
remove the reading already stored. Delete it in HealthLog if it should
go. The pass is
fail-soft like the ECG pass, and the job result carries only
`discovered/imported/duplicate/skipped/failed` lab counts.

### Cumulative HK type > daily aggregate

Cumulative quantity types — steps, active energy, walking/running
distance, flights climbed, time in daylight, and fall count — get
**collapsed into one estimated row per user-local day**. `export.xml`
contains source-specific records, not HealthKit's canonical daily
statistics, so the importer does not sum different devices or apps
into a source-blind total.

- Records are grouped by type, local day, and a SHA-256 hash of the
  available source name, source version, and device attributes.
  Values sum within each identified source-day; the largest
  source-day subtotal is selected deterministically. If every source
  attribute is absent, records remain separate rather than being
  trusted as one source. Raw source and device labels are not
  persisted.
- The row records `EXPORT_XML_SOURCE_MAX` provenance, its distinct
  contributor count, and the selected non-identifying source hash.
- External ID format: `stats:<HKType>:<YYYY-MM-DD>` (e.g.
  `stats:HKQuantityTypeIdentifierStepCount:2026-05-15`).
- The day boundary respects the user's timezone preference. The
  worker defaults to `Europe/Berlin` when no preference is set
  (`src/lib/jobs/apple-health-import-worker.ts`).
- XML intervals are not reconstructed or split. A record crossing
  midnight is assigned using its mapped timestamp and remains covered
  by the explicit estimate contract.
- A second import re-folds the same days onto the same external IDs.
  Equal-authority estimates update idempotently rather than duplicate.

The terminal job result exposes
`cumulativeEstimates: { days, rows }`; the web import card warns when
one or more cumulative days used this estimate path.

### Re-import idempotency

The two-axis idempotency story:

1. **File-level** — re-uploading the same `export.zip` (same SHA-256
   of bytes) short-circuits to the previous job only when that job
   used the current parser revision. Existing jobs may use revisions 1
   to 3; new jobs use revision 4, so an earlier successful archive can be
   deliberately processed again: revision 3 corrected the aggregation,
   revision 4 reads the lab results among the Health Records.
2. **Record-level** — when an older `export.zip` is re-exported from
   iOS (same history, slightly newer device timestamps), every
   record's external ID stays stable. The serialized reconciliation
   path matches the canonical identity and updates instead of
   inserting.

Practically: a user who exports monthly and re-imports each archive
sees fresh data merged in without duplicates. The job result line
in the status response reports `recordsInserted` and
`recordsUpdated` separately.

### WHOOP records and current export limits

Supported measurements written into HealthKit by another app are
handled by HealthKit type, not by a raw writer label. For example, a
supported heart-rate record written by WHOOP is imported as an
Apple Health measurement and participates in the normal source
priority rules.

WHOOP currently exports neither ECG recordings nor Blood Pressure
Insights to Apple Health. Those two WHOOP data classes therefore
cannot arrive through an Apple Health `export.zip`; a WHOOP writer
label on some other HealthKit record is not evidence of a WHOOP ECG
export. HealthLog's direct WHOOP OAuth/API integration remains
supported for the WHOOP data the API exposes.

## Admin variant — import on behalf of another user

`POST /api/admin/import-apple-health-export` is the cookie-only admin
variant (Bearer tokens never elevate to admin). The multipart body
adds a `userId` text field naming the target user; everything else
is identical to the user-facing flow.

The `ImportJob` row carries `triggeredByAdminId = admin.id` so the
status endpoint admits both the target user and the triggering
admin. Idempotency is scoped by target user and parser revision — an
admin re-uploading the same archive for the same user resolves to the
previous current-revision job.

Typical use: migrating a friend's history into their HealthLog
account when they cannot run the import themselves, or backfilling
a household member's data after the admin received the `export.zip`
out of band.

## Aggregate authority and recovery

Native HealthKit daily statistics submitted by the iOS batch endpoint
are canonical and carry `HEALTHKIT_STATISTICS` provenance. XML
source-maximum estimates carry `EXPORT_XML_SOURCE_MAX`. Both use the
same serialized reconciler with this ordering:

`LEGACY_UNKNOWN < EXPORT_XML_SOURCE_MAX < HEALTHKIT_STATISTICS`

A later XML import cannot overwrite native statistics. Native
statistics repair an XML estimate or legacy row in either arrival
order, and every material reconciled update or resurrection increments
`syncVersion`. Existing Apple Health `stats:*` rows are migrated to
`LEGACY_UNKNOWN`; they are never guessed or heuristically promoted.
To recover an already-corrupted legacy total, the user must re-upload
the original archive under parser revision 2 or sync native HealthKit
statistics. Without either input, the correct per-source total cannot
be reconstructed from the stored aggregate.

## Source-priority interaction

HealthLog's source ladder is **APPLE_HEALTH ≻ WITHINGS ≻ MANUAL ≻
IMPORT** for cumulative metrics (steps, active energy, distance,
flights, sleep, HRV, resting HR) and **WITHINGS ≻ APPLE_HEALTH ≻
MANUAL** for point measurements where the Withings device is the
primary sensor (weight, BP, body fat, body temperature, SpO₂, VO₂
max). The defaults live in `DEFAULT_SOURCE_PRIORITY` in
`src/lib/validations/source-priority.ts`.

Concrete consequences:

- Native HealthKit cumulative statistics are the canonical Apple
  Health stream for a day and outrank both XML estimates and Withings
  cumulative rows. An XML upload chooses the largest source subtotal
  only; it never claims to reproduce HealthKit's device de-duplication.
  Lower-priority rows stay in the database as an audit trail but drop
  out of the displayed per-day aggregation.
- If you weigh yourself on a Withings scale and also import Apple
  Health (which received the same reading via the Health Mate iOS
  app), the Withings row wins for display. Apple Health is
  second-hand for that metric.
- Manual entries always rank below either device source. The IMPORT
  source tag — the lowest rank — is reserved for legacy CSV/JSON
  imports that pre-date the Apple Health passthrough.

RMSSD HRV has its own ladder, **WHOOP ≻ OURA ≻ POLAR ≻ APPLE_HEALTH**,
separate from the SDNN one.

Override per-user via Settings > Source priority (`/settings/sources`).

## Failure modes

| Failure                                             | What you see                                                                    | Recovery                                                                                                                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Archive is missing `apple_health_export/export.xml` | `failureReason: "Archive is missing the apple_health_export/export.xml member"` | Re-export from the iPhone; a partial AirDrop or a renamed archive can lose the canonical entry.                                                                      |
| Archive is encrypted                                | `failureReason: "Encrypted ZIP entries are not supported"`                      | Apple does not encrypt the export — this means the file was repacked by a third-party tool. Re-export from iOS directly.                                             |
| Unsupported compression method                      | `failureReason: "Unsupported ZIP compression method <n> for export.xml"`        | Same recovery — re-export from iOS, which always emits method 0 (stored) or method 8 (deflate).                                                                      |
| Worker is not running                               | `503 Background worker is not running` from the kick-off endpoint               | The worker process is down. Check `docker compose ps` for the `app-worker` container (or `HEALTHLOG_PROCESS_TYPE=all` mode on the main `app` container) and restart. |
| Rate-limited                                        | `429 Too many import uploads, try again later`                                  | Wait sixty seconds; the limit is five uploads per minute per user.                                                                                                   |

The wide-event log line `import.apple-health.kickoff` (or
`import.apple-health.kickoff.denied` on failure) captures every
attempt with the upload size, SHA-256, and the resolved `ImportJob`
id for debugging.

## Garmin owners

Garmin Connect writes to Apple Health automatically, so the import path on this
page brings Garmin data in on iOS. The direct [Garmin](./garmin.md) integration
reads more (Body Battery, stress, Garmin's sleep score) with a key from your
own Garmin account.
