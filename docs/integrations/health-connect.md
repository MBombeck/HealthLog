# Health Connect import

HealthLog reads the export file of Android's Health Connect and folds
it into the same timeline as every other source. You export from the
phone, and either upload the file or let HealthLog fetch the scheduled
export from a WebDAV or Nextcloud folder; a background job imports it.
A live sync through a small Android app, HealthLog Sync, is in early
preview (see the last section). Rows from this path carry the source
`HEALTH_CONNECT`.

[HealthLog for Android](https://github.com/MBombeck/healthlog-android),
the native app, has the same sync built in, next to charts, medication
reminders and the rest of the record. Install one of the two: the full app,
or HealthLog Sync if you use HealthLog in the browser and only want the
background sync. Both need Android 9 or later.

## What you need

- An Android phone with Health Connect and its export feature. The
  export arrived with Android 15 and reaches Android 14 through a
  system update; if you do not see it, update Health Connect first.
- A cloud storage app on the phone (Google Drive, Dropbox, Nextcloud
  or any other app that offers itself as a storage location). Health
  Connect refuses to save its export to the phone's own storage or the
  Downloads folder, so the file always goes through a cloud first.
- A HealthLog account in a browser. The upload uses your normal
  session; there is no token to create.

## 1. Export on the phone

1. Open Health Connect (in the system settings, or the Health Connect
   app).
2. Go to **Manage data**, then **Export and import**, then
   **Scheduled export** or **Export now**, depending on the version.
3. Pick the cloud storage app as the destination. You can choose how
   often Health Connect exports again; HealthLog reads the file you
   upload, or the one it fetches from a folder you set up.

The result is a ZIP file named `Health Connect.zip` with a single
entry, `health_connect_export.db`. That entry is a copy of the phone's
Health Connect database (a SQLite file). Health Connect does not
encrypt it, so treat the file like any other export of your health
data.

## 2. Upload to HealthLog

Download the ZIP from the cloud to the computer or phone you use
HealthLog on, open **Settings > Export & import** and drop the file
onto the **Health Connect export** card.

The endpoint is `POST /api/import/health-connect-export`
(`multipart/form-data`, field `file`). It:

1. Allows five uploads per minute per account.
2. Refuses anything above **1 GiB**, once against the declared
   `Content-Length` and again while the body streams to disk, with
   `413` and `errorCode` `import.file.too_large` either way.
3. Streams the body to a temp file and hashes it with SHA-256 on the
   way. Uploading the same bytes again returns the earlier job
   (`idempotent: true`) instead of importing twice; a failed job never
   blocks a retry.
4. Runs one import per account at a time, Apple Health and Health
   Connect together. A second upload while one runs answers `409` and
   the file is discarded.
5. Records the upload's size and hash in the audit log, and nothing
   from inside the file.

`GET /api/import/health-connect-export/status` answers the account's
latest Health Connect job, or `null`. The card polls it while a job
runs.

## 3. What the import does

The worker extracts `health_connect_export.db` (at most 4 GiB, with
the same zip-bomb checks as the Apple Health importer) and opens it
read-only. The file is treated as untrusted input:

- It is opened with SQLite's `immutable` flag, so a database last
  written in WAL mode opens without its `-wal` and `-shm` files, and
  nothing is ever written next to it.
- Views, triggers and generated columns in the file cannot call
  functions with side effects (`trusted_schema=OFF`), and a view in
  place of one of the record tables refuses the whole file.
- Columns are looked up by name. Health Connect adds columns as its
  schema version moves, so their order differs between phones.
  Database versions below 9 are refused; versions above 27 (the newest
  known when this was written) are read, with a warning on the job.
  A table that lacks a column the importer needs is skipped and named
  in the job's `warnings`.

### What becomes what

| Health Connect                                                 | HealthLog                                                                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Weight, lean body mass (grams)                                 | `WEIGHT`, `LEAN_BODY_MASS` in kg                                                                                                          |
| Body fat                                                       | `BODY_FAT` in %                                                                                                                           |
| Body water mass, bone mass (grams)                             | `TOTAL_BODY_WATER`, `BONE_MASS` in kg                                                                                                     |
| Blood pressure                                                 | `BLOOD_PRESSURE_SYS` and `BLOOD_PRESSURE_DIA`, one pair per reading                                                                       |
| Resting heart rate, heart-rate variability (RMSSD)             | `RESTING_HEART_RATE`, `HRV_RMSSD`                                                                                                         |
| Oxygen saturation, respiratory rate, body temperature, VO2 max | the matching types                                                                                                                        |
| Blood glucose (mmol/L)                                         | `BLOOD_GLUCOSE` in mg/dL, fasting and after-meal context kept                                                                             |
| Heart rate                                                     | per minute inside the raw window (90 days unless changed); older history as hourly means with their range                                 |
| Steps, active calories, distance                               | one total per day                                                                                                                         |
| Floors climbed (Android sync only)                             | `FLIGHTS_CLIMBED`, one total per day                                                                                                      |
| Mindfulness sessions (Android sync only)                       | `MINDFUL_MINUTES`, one row per session with its length                                                                                    |
| Wheelchair pushes                                              | `WHEELCHAIR_PUSHES`, one total per day                                                                                                    |
| Resting energy (Android sync only)                             | `BASAL_ENERGY_BURNED`, one total per day as Health Connect integrates the basal metabolic rate                                            |
| Skin temperature (Android sync only)                           | `BODY_TEMPERATURE_DEVIATION`, the night's mean deviation from the wearable's own baseline                                                 |
| Height (Android sync only)                                     | the profile's height, only while the profile has none                                                                                     |
| Cycle details (Android sync only)                              | intermenstrual bleeding, basal body temperature, ovulation test, cervical mucus and sexual activity on the day's cycle log                |
| Sleep sessions and stages                                      | one row per stage; light sleep becomes core sleep, both awake stages awake time; a session without stages counts as asleep                |
| Exercise sessions                                              | workouts, with the Health Connect exercise type kept on the workout                                                                       |
| Menstruation flow and periods                                  | cycle day logs (needs cycle tracking switched on)                                                                                         |
| Hydration                                                      | daily water totals (needs the Nutrients module)                                                                                           |
| Nutrition records (meals)                                      | one meal each, with its name, meal type, time and nutrients; the day's nutrient totals are derived from them (needs the Nutrients module) |

Each reading keeps where it came from: the app that wrote it into Health
Connect and the device that took it, and, from the Android sync, how it came
about (entered by hand, recorded during an activity, or recorded
automatically). The measurement list shows it beside the
source, for example "Health Connect" with "Samsung Health · Galaxy Watch6"
under it. Day totals and the hourly heart-rate means carry no origin, because
Health Connect folds them from several apps.

Left out on purpose: exercise routes,
planned workouts, Health Connect's access logs, the "out of bed" sleep
stage, and an "unknown" sleep stage inside a session that also has real
stages.

### When several apps write the same thing

The export holds every app's data side by side. Summing them would
count a step the phone and the watch both saw twice, so:

- A day total (steps, calories, distance, water, nutrients) comes from
  one app per day: the first one your Health Connect app priority
  list names for that category, otherwise the app with the largest
  total.
- Heart rate comes from one app per hour, by the same rule.
- Of two overlapping sleep sessions or workouts from different apps,
  the one from the higher-ranked app is kept. The live sync cannot read
  that ranking and stores both workouts; lists, statistics and reports
  count two that overlap, name the same sport and start within five
  minutes as one, the longer recording.
- Two apps writing the same type at the same instant keep the
  higher-ranked app's value.

### Apps HealthLog already connects to

If your account has the Withings, Google Health, Oura, Polar or WHOOP
integration connected, that app's records in the export are
left out: HealthLog already receives them directly, and importing them
again would put every reading in twice. With Garmin or Strava connected
only that app's workouts are left out; Garmin's other readings come in
from both sides and the source order picks one. As a further safety net, a
reading that matches one already stored under another source (same
type and value within two seconds) is left out too. The job result
lists how many records each app contributed and which apps were left
out.

### Importing again

Every row is keyed by the record's Health Connect ID (`hc:<uuid>`),
day totals and hourly means by their `stats:` ID. Importing the same
export again writes nothing; a newer export that overlaps an older one
adds only what is new. A value that changed on the phone is updated.
A value, workout or meal you deleted in HealthLog comes back with an export
you upload that holds it, since you chose to import that file, also when
you upload the same file again; the sync from the phone and an export
fetched from a folder leave it deleted. A day's total the phone has
synced is never lowered by an export, which may have been written before
the day was over. An export can raise it, and then the higher total stands
until a higher one arrives: a later export with less does not take it back,
nor does a lower total from a phone whose app sends `replaces`
([below](#the-wire)). For steps and the
other day totals among your measurements there is one more way: delete the
day's value in HealthLog and import an export with the right total. The day
then takes that total, and the phone can correct it again. Deleting alone
leaves the day empty, because the phone does not bring it back. A day's water
cannot be deleted singly, so there only a higher total helps.

Heart rate imported per minute ages the way Apple Health heart rate
does: once a minute is older than the raw window, the nightly pass folds
its hour into one hourly mean and removes the minutes. The window is set
under Admin, System status: 90 days unless changed, 180, 365, or no fold
at all, which keeps every minute. A later import of an export that still
holds those minutes leaves them out, so an hour is never counted twice.

## Privacy

- The uploaded ZIP and the extracted database are deleted as soon as
  the job ends, whether it succeeded or failed. A periodic sweep
  removes anything a crash left behind.
- The job result holds counts only: per measurement type and per app.
  No value, no timestamp and no text from the file (notes, titles)
  is stored on the job.

## Operator notes

- The worker uses Node's built-in `node:sqlite` module. It needs no
  flag on Node 22 and prints one `ExperimentalWarning` per process.
- Memory stays bounded: the database is read in batches of 500 rows
  and aggregated inside SQLite, so what the import keeps alive does not
  grow with the length of the history. Measured under a 792 MB heap,
  one and three years of minute-by-minute heart rate peaked at about
  160 MB of heap in total.
- Split web and worker containers need a shared staging directory,
  exactly as for the Apple Health import.
- The status of a running job shows up under **Settings > Export &
  import**; a job interrupted by a restart is marked failed by the
  same reconcile pass that watches Apple Health imports.

## Fetching the scheduled export from a folder

Health Connect can export on a schedule into a cloud app. When that cloud is
a WebDAV server or Nextcloud, HealthLog can fetch the file on its own, so
nothing has to be downloaded and uploaded by hand. When the cloud is Google
Drive, or the file already lands on the server, connect that folder instead:
[document folders](../self-hosting/document-folders.md).

1. On the phone, set up a **Scheduled export** into the Nextcloud app (or
   any app that writes to a WebDAV folder), for example daily.
2. In Nextcloud, create an **app password** under **Personal settings >
   Security**. Use it instead of the account password.
3. In HealthLog open **Settings > Integrations > Health Connect from a
   folder** (it sits with the other connections, since HealthLog fetches the
   file on its own) and enter:
   - the folder's WebDAV address, for Nextcloud
     `https://cloud.example/remote.php/dav/files/<user>/<folder>` (no user
     name or password inside the address);
   - the file name, `Health Connect.zip` unless the phone names it
     differently;
   - the WebDAV user name and the app password.

HealthLog then reads the file about every six hours, and at once on **Fetch
now**:

- The request goes through the app's outbound wrapper with a timeout and no
  redirects followed, so the credentials cannot be bounced to another host.
  The last `ETag` is sent back, so an unchanged file is not downloaded again.
- The download streams to disk, hashed on the way, and stops at 1 GiB.
- A file whose SHA-256 matches one already imported is skipped. Any other
  goes through the same queue and importer as an upload, so the import, its
  limits and its summary are the ones described above.
- A failure (file not found, credentials refused, server down) waits thirty
  minutes, then doubles up to a day, and the card names the last outcome.
  An import that is already running for the account is retried in thirty
  minutes.
- Every fetch is also recorded as a connection, `health-connect-remote`, so
  its state shows on **Settings > Integrations**, in
  `GET /api/integrations/status` and in the assistant's integration status
  like any other source. A refused user name or app password reads as
  "action needed" until a new password is saved; a missing file, a redirect
  or an address the server does not allow is reported as a lasting problem;
  a timeout or a server error is retried. Pausing or removing the folder
  ends the connection.

The password is stored encrypted with the app's encryption key and never
shown again. Removing the folder deletes it; the imports stay. It only ever
goes to the server it was entered for: moving the folder to another server
asks for the password again, and saving a password asks you to confirm it is
you (sign in again, or re-enter your password or second factor) when the
session is older than five minutes. A public folder address must start with
`https://`, because the password travels with every fetch.

The folder is not part of a backup, like the other connections to systems
of your own (Nightscout, Dawarich, Paperless-ngx): a backup file is not a
credential store, and on another server the address would point somewhere
that server's operator never allowed. The imported data travels as usual;
after a restore, enter the folder once more. A file that was imported
before the restore is not imported twice: its rows are recognised by their
identity.

**A folder on your own network.** A public address works without any
setting. A Nextcloud reachable only on the home network or a VPN needs its
exact origin listed by the person running the server, in
`HEALTH_CONNECT_WEBDAV_PRIVATE_ORIGINS` (comma-separated
`scheme://host[:port]`, never a suffix or a range), the same rule as
Nightscout and Dawarich. Link-local and cloud metadata addresses stay
refused even when listed. A listed origin may be `http://` (a home
Nextcloud without a certificate); the grant names the scheme, so only that
exact plain-http origin is allowed, and the password then crosses the home
network unencrypted.

The fetch answers with an outcome (`not found`, `refused the password`,
`server error`) for any path on an allowed server. It returns no content, but
it does tell an account whether a path exists on a server the operator listed.

The endpoints are `GET`, `PUT` and `DELETE /api/import/health-connect-remote`
and `POST /api/import/health-connect-remote/fetch`; the background pass is the
`health-connect-remote-fetch` queue, hourly, reading only the folders that are
due.

## HealthLog Sync for Android (early preview)

HealthLog Sync is a small open-source Android app (Apache-2.0, package
`dev.healthlog.sync`) that reads Health Connect in the background and sends
what changed to your own HealthLog server. The app is in testing; the server
side ships with 1.50.0 behind the feature key `health-connect.sync` on
`GET /api/version`. It writes with the same mapping and the same rules as the
export import, so a record that arrives live and later in an export ends up as
one row.

### Pairing

Under **Settings > Integrations**, "Connect Android device" shows a QR code.
Scan it with the phone's camera. When HealthLog is open on that phone, tap
"Open app" instead, or copy the server address and the one-time
code below the QR code into the app. The code is valid for ten minutes and
pairs one device once; "New code" makes another. The app gets a token that can
do exactly two things: read the sync state and send batches. It cannot read
your data back. The token lasts a year and every sync moves that out, so a
phone in use never expires and a lost one stops within a year. The paired phone
is listed in the same group; "Disconnect" removes it and its token at once.

A phone that stops syncing is told like a quiet iPhone: the same stall rule,
the same notice, linked to `/settings/integrations#health-connect-app`.

### What it sends

Spot readings (weight, body fat, lean mass, body water mass, bone mass, blood
pressure, resting heart rate, RMSSD, SpO2, respiratory rate, glucose, body
temperature, VO2 max), heart-rate series, sleep with its stages, mindfulness
sessions, and exercise sessions as records; steps, active energy, distance
floors climbed (`FLOORS_CLIMBED_TOTAL`), resting energy
(`BASAL_CALORIES_TOTAL`) and wheelchair pushes
(`WHEELCHAIR_PUSHES_COUNT_TOTAL`) as day totals computed by Health Connect,
so its own app priority already removed doubles; heart rate from before
`rawHeartRateFrom` as hourly means; nutrition records as meals (`NutritionRecord` with
`name`, `mealType` and its nutrients in `fields` under the export's column
names: `energy` in small calories, masses in grams); the server derives the day's nutrient totals from them,
one app per day as the export import does; hydration as day totals computed
by Health Connect (`HYDRATION_VOLUME_TOTAL`, litres), written as the day's
Health Connect water figure through the same day-total write as the meal
totals; menstruation flow and period records as cycle day logs; and the ids
Health Connect reports deleted. `state` lists what is taken.

Records carry how they came about (`recordingMethod`), and sleep, exercise
and mindfulness sessions their title and note, once `state` lists the
`record-detail` capability. The recording method is stored on the reading and
shown beside its origin; a reading stored before the app sent it learns it
when the record comes again. A workout keeps its title and note encrypted (cut to 400 and 4,000
characters) and shows them on its detail page; a changed title or note on a
session sent again updates it, while a title removed in Health Connect stays.
A mindfulness session or a night keeps them as the reading's note, also
encrypted and cut to the 200 characters a note holds. That note only fills a
reading without one: a note you wrote in HealthLog is never replaced.
The export import reads an exercise session's title and
note too.

Once `state` lists `workout-detail`, an exercise session also carries what
the workout page shows for it: Health Connect's totals over the session
(`totals`: energy, distance, steps, elevation gained, heart rate min, mean
and max, and the pause time), its heart-rate curve (`samples`, at most 2,500
points) and its route (`route`, at most 2,500 points with latitude, longitude
and altitude). The totals fill the workout's own figures, the curve becomes
its heart-rate series, and the route is stored encrypted, only while
"Store workout routes" is on; otherwise it is dropped and the workout lands
without it. `state` says which under `storesRoutes`, so an app sends a route
only while that is true, and none to a server without the field. A session sent again with changed figures, curve or route
updates them and answers `updated`. Curve and route points count toward the
batch's 5,000 samples. Deleting the session in Health Connect takes the curve
and route with it. The export import does not read routes or totals yet. A meal keeps every nutrient Health Connect has, chloride, folic
acid, trans and unsaturated fat and the energy from fat included.

Meals and hydration need the Nutrients module and cycle records need cycle
tracking. While either is off, `state` leaves its types out of `wantedTypes`
and `wantedAggregates`, so the app does not read them; once the module is
turned on they are listed and the app reads their history from the start on
its next run. An item that arrives anyway while the module is off answers
`skipped` with `nutrients_module_off` or `cycle_module_off` and nothing is
stored. A water
total of 0 for a day means no hydration record is left for it and removes
that day's Health Connect figure, so the day shows another source's figure
or none, never 0 ml.
Water entered by hand stays its own entry and adds on top; of the whole-day
sources (Apple Health, Health Connect, a bridge) the largest counts.

A flow record writes the cycle day it falls on (in its own zone offset), a
period record every day it covers, at most 15, as light flow unless a flow
record names that day. A day you or another source already logged stays as
it is (`day_logged_elsewhere`), and a day Health Connect wrote becomes yours
once you change or add anything to it in HealthLog: neither a later record nor a deletion on the
phone touches it again. Of two flow records on one day the heavier
flow stands (`heavier_flow_same_day`), unless the same batch deletes the
other one. Sending a record again changes
nothing; a period sent again with a shorter span takes its dropped days back
out, and deleting a record removes the days it wrote. A day you deleted in
HealthLog stays deleted when its record is sent again (`deleted_in_healthlog`);
a day the record's own deletion in Health Connect removed comes back if the
record does. The first bleeding day opens its cycle, as it does for every
other way of logging a period.
Intermenstrual bleeding, basal body temperature, ovulation tests, cervical
mucus and sexual activity each fill their own field of the cycle day they
fall on, under the same rules: never over a day logged elsewhere, never over
a day you deleted. The day remembers which record filled which field, so
deleting the record takes back that field alone; a day only such records
created goes with its last one, and deleting a flow record keeps the details
of its day. A record moved to another day takes its field along. Sexual
activity is stored under the cycle module's sensitive-category encryption.
Unknown and unusual mucus have no counterpart and answer `no_value`. The
export import does not read these five yet.

A skin-temperature session becomes the night's `BODY_TEMPERATURE_DEVIATION`:
the mean of its deltas from the wearable's baseline, at the session's end.
A height fills the profile's height when it has none and never replaces one
(`profile_height_set`); BMI and the waist-to-height ratio read it from
there. Deleting a height record leaves the profile as it is.

### When an app revises a night

A night sent again replaces the version HealthLog holds: a stage it no longer
has goes. Three things of yours stay:

- a stage or a whole night you deleted stays deleted;
- a stage whose time you corrected keeps it, as long as the night still has
  that stage. HealthLog reads the correction from the audit log, so it holds
  for as long as the log does, 365 days unless the operator changes
  `AUDIT_LOG_RETENTION_DAYS`. When the app deletes the night and writes it
  again, the time comes from Health Connect;
- a night of which you deleted every stage the phone sends is left as you see
  it.

### Several phones on one account

Each phone counts its own day. Of their totals the largest is the day's:
steps, energy, distance, floors, wheelchair pushes and water are never added
up, because two phones usually see the same watch and the same apps. A phone
that counts less answers `unchanged` and changes nothing; a phone that
corrects its own total, up or down, or sends 0, changes its own count only,
and the other phone's stands again if it is now the larger. An hourly mean
stays as the first phone sent it; with a second phone on the account an hour
already stored answers `skipped`, reason `same_instant_exists`. A day's screen
time is that of the phone used more, with its unlocks, categories and apps,
and is not added up either. If that phone later corrects the day below the
other's minutes, the correction stands until the other phone sends the day
again, because the server keeps the breakdown of one phone only.

The app installed again on the same phone, or paired again, is the same phone:
what it sends replaces what the earlier install counted, up or down, and its
app switch is the one that counts. The server knows it by the model and by the
earlier install having gone quiet, so two phones of one model are told apart
only once both have synced since the second was paired. What a removed phone
sent stays. A total that came from an export import, or that a restore brought
to a server the phone was not paired with, belongs to no phone, and the next
one to send that day replaces it.

### Screen time

Screen time does not come from Health Connect but from Android's usage data,
which the app reads once you grant it usage access in the phone's settings
(Settings, Apps, Special app access, Usage access). Without that grant
everything else syncs as before. Per local day the app sends one
`SCREEN_TIME_DAY` aggregate: the foreground minutes of every app with the
launcher and the system UI left out (`totalMinutes`, stored as
`SCREEN_TIME`), the minutes from 21:00 to midnight (`eveningMinutes`,
`SCREEN_TIME_EVENING`), the unlocks (`unlocks`, `PHONE_UNLOCKS`) and the
minutes per app category (`categories`, from Android's own category of each
app: social, video, game, audio, news, productivity, maps, image,
accessibility, other). The running day is sent again on every run with
`partial: true` and overwrites the stored figures; a day computed earlier
than the stored one answers `skipped`, reason `stale`.

Single app names are sent only while the app's own switch for them is on;
it is off by default. Then a day carries `appLevel: true` and `apps` with
package, label, category and minutes. The server stores that list encrypted
at rest, shows it only to the account's owner (never to someone reading a
shared record) and keeps it out of its logs. A day sent with `appLevel:
false` deletes every app list this phone sent, so turning the switch off
cleans up on the next sync; the lists of another phone follow that phone's
switch. A batch in which any day says
`appLevel: false` stores no app names on any of its days. Removing the phone
under Settings, Devices deletes its lists too, without the phone.

Limits worth knowing:

- Android keeps the raw usage events only for a few days, so the first sync
  brings about the last week, not more.
- The numbers can differ slightly from Digital Wellbeing, which has no public
  interface and counts some things (picture-in-picture, calls) by its own
  rules. Some manufacturers count their own system services differently.
- The app sends screen time only to a server whose `state` lists
  `SCREEN_TIME_DAY` in `wantedAggregates`.

### The wire

The QR code and the button that opens the app hold
`healthlog-sync://pair?server=<origin>&code=hcp_<32 hex>`.

| Route                              | Auth                                     | What it does                                                                                                                                      |
| ---------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/health-connect/pairing` | session, recent sign-in                  | mints the code, answers `{ code, expiresAt, link }`                                                                                               |
| `POST /api/health-connect/pair`    | the code in the body                     | answers `{ token, tokenExpiresAt, deviceId, server: { version } }`                                                                                |
| `GET /api/health-connect/state`    | device token                             | wanted types and aggregates, apps to leave out, `rawHeartRateFrom` and `rawDenseFrom`, newest reading per type, `rereads`, limits, `capabilities` |
| `POST /api/health-connect/batch`   | device token, `Idempotency-Key` required | records, aggregates, deletes; one result per item                                                                                                 |

Every record may name its origin: `package` (`metadata.dataOrigin.packageName`),
`deviceType` (`metadata.device.type`) and `device` with `manufacturer` and
`model` (`metadata.device`). Package and device are stored on each row the
record becomes, in `externalSourceVersion` as `<package>|<manufacturer model>`,
the column that holds the product type for Apple Health; the device class
goes to `deviceType` as before. `device` is a later field, and the batch
refuses fields it does not know, so the app sends it only when `state` lists
`record-origin` under `capabilities`. A row stored without an origin gets it
when its record is sent again; a known origin is never replaced.

A heart-rate series longer than the sample limit is sent in parts: several
records with the same `id`, each inside the limit. The samples are stored
under the record id and their own time, so the parts add up to one series and
one delete removes all of them.

An exercise session's `exerciseType` is the constant of the Jetpack library
(`androidx.health.connect.client.records.ExerciseSessionRecord`, so `56` is
running), not the platform numbering a Health Connect export uses; the two
number the same sports differently, and the export import keeps its own. A
type HealthLog has no sport for is stored as Other, with the code kept.

A spot reading's `fields` use the export's column names and units (`weight`
and `mass` in grams, `systolic`/`diastolic` mmHg, `level` mmol/L with
`relation_to_meal`, `temperature` °C, and so on). Instants are ISO 8601 with
seconds; instants carry `zoneOffsetSeconds`, sessions and series
`startZoneOffsetSeconds`/`endZoneOffsetSeconds`.

```json
{
  "phase": "live",
  "records": [
    {
      "id": "6b1f…",
      "type": "WeightRecord",
      "package": "com.sec.android.app.shealth",
      "deviceType": 3,
      "device": { "manufacturer": "samsung", "model": "SM-R960" },
      "time": "2026-11-30T06:12:00Z",
      "zoneOffsetSeconds": 3600,
      "fields": { "weight": 81250 }
    },
    {
      "id": "…",
      "type": "HeartRateRecord",
      "start": "…Z",
      "end": "…Z",
      "samples": [{ "time": "…Z", "bpm": 62 }]
    },
    {
      "id": "…",
      "type": "SleepSessionRecord",
      "start": "…Z",
      "end": "…Z",
      "stages": [{ "start": "…Z", "end": "…Z", "stage": 5 }]
    },
    {
      "id": "…",
      "type": "ExerciseSessionRecord",
      "start": "…Z",
      "end": "…Z",
      "exerciseType": 56
    },
    {
      "id": "…",
      "type": "MenstruationFlowRecord",
      "time": "…Z",
      "zoneOffsetSeconds": 3600,
      "flow": 2
    },
    {
      "id": "…",
      "type": "MenstruationPeriodRecord",
      "start": "…Z",
      "end": "…Z"
    }
  ],
  "aggregates": [
    {
      "metric": "STEPS_COUNT_TOTAL",
      "day": "2026-11-29",
      "value": 9123,
      "computedAt": "…Z"
    },
    {
      "metric": "HYDRATION_VOLUME_TOTAL",
      "day": "2026-11-29",
      "value": 1.75,
      "computedAt": "…Z"
    },
    {
      "metric": "SCREEN_TIME_DAY",
      "day": "2026-11-29",
      "partial": false,
      "computedAt": "…Z",
      "totalMinutes": 213,
      "eveningMinutes": 48,
      "unlocks": 61,
      "categories": { "social": 80, "video": 40, "other": 43 },
      "appLevel": false
    },
    {
      "metric": "HEART_RATE_BPM",
      "hour": "2026-03-01T07",
      "zoneOffsetSeconds": 3600,
      "avg": 64,
      "min": 51,
      "max": 92
    },
    {
      "metric": "OXYGEN_SATURATION_PCT",
      "hour": "2026-03-01T03",
      "zoneOffsetSeconds": 3600,
      "avg": 96.3,
      "min": 94,
      "max": 98
    }
  ],
  "deletes": ["…"]
}
```

The answer has one result per item, `inserted`, `updated`, `unchanged`,
`skipped` (with a reason such as `same_reading_other_source` or
`type_not_wanted`), `rejected` (malformed), `deleted` or `not_found`. An item
no database could hold (a time before 1900 or more than ten years ahead, a day
that is not on the calendar, a NUL character or half a surrogate pair in the
app's or the device's name)
is `rejected` by itself, and one the database refuses is `skipped` with
`unwritable`; the others of the batch are stored. When the database is busy or
unreachable the request fails, and the app sends the batch again. A batch
holds at most 500 items, 5,000 heart-rate samples and 4 MiB. Too many batches
a minute, or too many heavy batches at once on the server, answer 429 with
`Retry-After`; the app waits and sends the same batch with the same key. Any
401 means the phone was disconnected and has to be paired again. The full
contract is in the OpenAPI document under these four paths.

SpO2 and respiratory rate older than `rawDenseFrom` in `state` (the same
instant as `rawHeartRateFrom`) are sent as one `OXYGEN_SATURATION_PCT` or
`RESPIRATORY_RATE_PER_MIN` aggregate per local hour, when `state` lists it
under `wantedAggregates`: the mean, minimum and maximum of the hour's
readings, which the phone computes itself because Health Connect has no such
aggregate. Respiratory rates outside 3 to 60 a minute are left out before the
mean is taken, as the server refuses them when they arrive raw. The server
stores it as exactly the hourly row its nightly fold writes when the readings
arrive raw, so an older app that still sends every reading ends up with the
same row, minus the hour's minimum and maximum, which the fold keeps on the
day's figures instead. An hour that already holds raw readings keeps them,
and the aggregate is answered `skipped`, reason `hour_already_raw`.

A phone's total says what that phone knows. A new phone whose Health Connect
is only partly filled has a small figure for a day the old phone counted whole,
and Health Connect answers nothing for a day it does not let the app read, as
for a day without a record. When `state` lists `day-total-replaces` under
`capabilities`, every day total carries `replaces`:

```json
{
  "metric": "STEPS_COUNT_TOTAL",
  "day": "2026-11-29",
  "value": 700,
  "replaces": 9123,
  "computedAt": "…Z"
}
```

`replaces` is the total this phone last sent for the day, or `null` when it
never sent one. When the answer to a total never came, the phone sends both
that one and the last confirmed one as a list, at most four, and either may
match. A total at least as high as the stored one is taken as before.
A lower one is taken only when `replaces` equals the total stored for this
phone, in the unit and rounding it is stored in; otherwise it is answered `skipped`, reason
`lower_than_stored`, and the phone neither sends it again nor remembers it as
sent. With several phones on the account each lowers its own total only, and
the day keeps showing the largest. A phone that never counted the day sends its
own total, which is kept beside the larger one (`unchanged`). Only a total no
phone is known for, from an import or a restored backup, has to be named to be
lowered. A 0 that carries `replaces` takes this phone's total
back; when no other phone has one, the day has no figure, not a figure of 0. A total sent for the day afterwards is stored
again, unless it was computed before that. Without the field the last total
stands, and a 0 is stored as 0.

`computedAt` decides which of two totals is the newer one, whatever the value:
one sent again unchanged takes the later time, and a day taken back keeps the
time it was found empty, so nothing computed before that and delivered late
gets in. A time more than five minutes ahead of the server's clock counts as
the moment it arrives, so a phone with a wrong clock does not hold a day
against the totals after it.

The remembered totals belong to the phone that sent them. The app keeps them
out of every backup and device transfer; on a new or restored phone there are
none, and it sends `null`.

A meal follows the same thought. When `state` lists `meal-replaces`, every
`NutritionRecord` carries `replaces`, and the result of a stored one then
carries the meal's `state`, an opaque name for what it holds. `replaces` is the
`state` this phone last got for the record, a list of at most four after a lost
answer, or `null`. A record that would take a nutrient or part of one out of
the stored meal without naming its state is answered `skipped`, reason
`would_lose_nutrients`, and the meal and the day's total stay as they are.

An answer in a 200 is final for the app, so a record the server turned away
does not come again by itself. When the server wants it after all, `state`
says so under `rereads`: per record type or aggregate metric a `key` and
`from`, the instant to read from (null for the whole history). The app reads
that type once per key and sends it as `backfill`; its change token stays
where it is. The server asks after a Health Connect exclusion is removed
(what it kept out), after a backup is restored (what arrived since the backup)
and, once with the update to 1.51, for the meals sent before it took all of
their nutrients. Old meals are asked for 75 days back at most, because
until 1.51 HealthLog remembered a deleted meal no longer than that. It never asks a phone for something from before it was
paired, because that phone reads its whole history anyway, and an app that
does not know the field ignores it.

When `state` lists `gzip` under `capabilities`, the app may send a batch with
`Content-Encoding: gzip`. The 4 MiB cap then holds for the decompressed body,
and a body that inflates past it is refused 413 as soon as it does. A
`Content-Encoding` other than `gzip` is refused 415, and a stream that is not
gzip or is cut short 400. The `Idempotency-Key` stays the key of the batch,
and a retry sends the same compressed bytes.
