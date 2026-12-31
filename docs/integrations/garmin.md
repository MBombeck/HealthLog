# Garmin

HealthLog reads Garmin Connect directly through Garmin's **Personal API**: you
create a key for your own account in Garmin Connect, paste it into HealthLog,
and the server pulls your data every hour. Nothing is pushed by Garmin, and
nothing is written back.

The Personal API is for your own data only. Each person on an instance
creates and pastes their own key; there is no shared app and no operator
setup.

## Create a key

1. Open [Garmin Connect > Settings > Personal API](https://connect.garmin.com/app/settings/personalApiToken).
2. Create a key and choose how long it stays valid: 30, 90, 180 days or one
   year.
3. Copy it right away. Garmin shows the key once.

## Connect

Open **Settings > Integrations > Garmin**, paste the key, and pick the same
validity you chose in Garmin Connect. HealthLog checks the key with Garmin
before storing anything, so a mistyped or revoked key is refused on the spot.
The key is stored encrypted at rest and is never shown again, logged or sent
anywhere but Garmin.

Accounts registered with Garmin's China service work too: pick **Garmin
Connect China** as the service. The key is only ever sent to the service you
pick.

After connecting, the last 30 days arrive within a minute and the rest of your
history follows in the background. The card says "Older history is loading in
the background" until it is done.

## Key expiry

Garmin keys expire and cannot be extended. Garmin does not report a key's end
date through the API, so HealthLog works it out from the validity you picked
at connect, and replaces that estimate with Garmin's own date once the key is
in its last day (the short-lived tokens it buys are cut off at the key's end).

From seven days before the end the card says when the key expires. When it
has expired, or you revoked it in Garmin Connect, syncing stops and the card
asks for a new key: create one, open **Replace key** in the card's menu and
paste it. Nothing imported is lost. If you did not pick a validity, the card
says that it cannot warn ahead; **Key validity** in the card's menu sets it
afterwards, together with the day you created the key, without pasting the
key again. A key Garmin turned down is asked about again once a day, so a
refusal that passes on its own clears without you doing anything.

## What comes through

| Garmin data                                                           | HealthLog type                                           | Unit          |
| --------------------------------------------------------------------- | -------------------------------------------------------- | ------------- |
| Steps                                                                 | `ACTIVITY_STEPS`                                         | steps         |
| Step distance                                                         | `WALKING_RUNNING_DISTANCE`                               | m             |
| Floors climbed                                                        | `FLIGHTS_CLIMBED`                                        | flights       |
| Active calories                                                       | `ACTIVE_ENERGY_BURNED`                                   | kcal          |
| Resting calories                                                      | `BASAL_ENERGY_BURNED`                                    | kcal          |
| Resting heart rate                                                    | `RESTING_HEART_RATE`                                     | bpm           |
| All-day average stress level                                          | `STRESS_LEVEL`                                           | 0–100         |
| Body Battery (the day's high)                                         | `BODY_BATTERY`                                           | 0–100         |
| Intensity minutes, moderate and vigorous                              | `MODERATE_ACTIVITY_MINUTES`, `VIGOROUS_ACTIVITY_MINUTES` | minutes       |
| Sleep stages (light, deep, REM, awake)                                | `SLEEP_DURATION` per stage                               | minutes       |
| Sleep score                                                           | `SLEEP_SCORE`                                            | 0–100         |
| Average overnight SpO₂                                                | `OXYGEN_SATURATION`                                      | %             |
| Average overnight breathing rate                                      | `RESPIRATORY_RATE`                                       | breaths/min   |
| The night's sleep need                                                | `SLEEP_NEED`                                             | minutes       |
| Overnight HRV (RMSSD)                                                 | `HRV_RMSSD`                                              | ms            |
| Heart rate through the day, a reading every two minutes               | `PULSE`                                                  | bpm           |
| SpO₂ readings through the day and night                               | `OXYGEN_SATURATION`                                      | %             |
| Overnight HRV readings, one every five minutes                        | `HRV_RMSSD`                                              | ms            |
| Weight, BMI, body fat, body water, muscle and bone mass, visceral fat | the body-composition types                               | kg, %, rating |
| Activities                                                            | workouts                                                 |               |
| Heart rate over each new activity, from its original file             | the workout's series                                     | bpm           |
| Logged period days                                                    | the cycle tracker                                        |               |

Notes:

- Garmin's HRV is RMSSD and lands on `HRV_RMSSD`. Garmin reports no SDNN, so
  nothing is written to `HEART_RATE_VARIABILITY`.
- Stress and Body Battery are Garmin's own scores and keep types of their own.
  They are not mixed into HealthLog's computed stress score.
- Days you did not wear the watch import nothing, not zeros.
- Steps, floors, distance, active and resting calories arrive as one total
  per day; the Personal API has no hourly figures for them. "Today so far"
  on Insights therefore sets today's total, as last synced, against your
  usual full day instead of what is usual by this hour.
- The breathing rate is the night's average from the sleep summary. Garmin's
  all-day respiration is not imported, so daytime breathing never mixes into
  the overnight rate the sleep views show.
- Period days are only added on days you have not logged yourself; your own
  entries are never changed. Cycles Garmin only predicts are not imported.
- Weigh-ins are read back to the start of Garmin Connect, also from before
  your first watch, so a scale-only account gets its whole history.
- A night you delete in Garmin Connect, or that Garmin turns into a nap, is
  removed here on the next sync, as long as the sync still reads that night:
  the last seven days, or further back after an outage.
- Data Garmin does not provide for your account (a menstrual-cycle summary
  when you track none, for example) is skipped, does not count as an error,
  and is listed under **Details for a bug report** on the card.
- When the same data also arrives through Apple Health or Health Connect, the
  source order in **Settings > Source priority** decides which one a chart shows.
  Workouts are the exception on Android: while Garmin is connected here, the
  ones Garmin Connect writes to Health Connect are left out.
  Garmin ranks with the other watches, under pulse, SpO₂ and HRV alike.

## The original FIT file of an activity

A workout synced from Garmin has a download button on its detail page. It
hands out the activity's original FIT file, the one Garmin Connect's "Export
original" gives, fetched from Garmin when you press it and never stored on
the server. The file can go into another app, or back into HealthLog through
the FIT import. Workouts from other sources have no original to hand out and
show no button. The route is `GET /api/export/workouts/{id}/fit` and counts
towards the ten exports an hour.

## Heart rate over an activity

The activity list gives a summary per workout: duration, distance, energy,
average and peak heart rate. The curve over the session is only in the
activity's original FIT file, which the Personal API serves as well. After
each hourly sync, HealthLog downloads the files of activities that arrived
in the last day (up to five per run), reads them with the same importer as
the **Activity file (FIT)** card, and adds the heart-rate, speed, power and
cadence series to the Garmin workout, together with the figures the watch
computed for the session (recovery time, sweat loss, training load and the
running dynamics). A figure Garmin's summary already carried, such as the
training effect, keeps Garmin's value. The workout itself is still the
summary Garmin sent. The GPS track in the file is kept only when **Workout
routes** is switched on.

A file Garmin does not serve, or one that cannot be read, is skipped and not
asked for again that day; a refusal of the downloads does not count as a
sync error. Activities that started more than 30 days before they
arrived here, such as those from before you connected, keep their summary only.
To add the curve to one of them, export it in Garmin Connect (**Export
original**) and drop the ZIP onto the **Activity file (FIT)** card: it finds
the Garmin workout and adds the curve there instead of creating a second one.
See [Data import](./data-import.md#4-activity-files-fit).

## Readings through the day

Besides the summaries, HealthLog reads three series Garmin keeps per day:
heart rate through the day (a reading every two minutes), the SpO₂ readings
and the HRV readings of the night (one every five minutes). They land as
ordinary readings: each has a chart of the day on its page (Pulse, SpO₂,
HRV) that pages back day by day, and HRV and SpO₂ also show as lines over the
night on the sleep page, where the night has a timeline. The summaries stay as they were: resting heart rate, the
night's average SpO₂ and the night's HRV average are still their own values,
and the heart rate of a workout still comes from the activity file.

- The hourly sync reads yesterday and today, and up to a week back when the
  watch has not synced for a while. Your history is read once in the
  background, one day per request, newest first, as far back as your Garmin
  history goes; a kind your watch of that time did not record stops after
  60 days in a row without a reading. An account connected before this existed reads it back
  the same way after the update.
- Each reading is stored under its own time, so reading the same day twice,
  or two ranges that overlap, adds nothing.
- On days where Garmin has no single SpO₂ readings, which is common, the
  hourly averages are stored instead, each on its hour.
- A night's HRV readings start the evening before the day Garmin files them
  under; each is stored at the time it was taken, so the evening part counts
  toward the evening's day.
- Like Apple Health and Health Connect samples, readings older than the raw
  window (Admin, System status; 90 days unless changed, or no fold at all)
  are folded into one value per hour. Garmin's nightly averages are not
  folded.
- Body Battery over the day and a timeline of the sleep stages are not part
  of this: the first is planned without a date, and the Personal API does not
  provide the second.

## What the Personal API does not carry

Training Readiness, Training Status, acute training load and recovery time
are not part of the Personal API. If you read them elsewhere, for example
through a Home Assistant integration, push them through an ingest token: see
[Home Assistant](./home-assistant.md#garmin-training-figures). They land as
`TRAINING_READINESS` and `ACUTE_TRAINING_LOAD` and show on the recovery page
beside Body Battery.

## Limits

- Garmin sets how many requests a key may make. HealthLog reads one resource
  at a time and stops the hour's run at Garmin's first rate-limit answer; the
  history backfill waits as long as Garmin asks before it goes on, and spaces
  the day-by-day reads of the readings through the day two seconds apart.
- Disconnecting removes the key from HealthLog. It stays valid at Garmin until
  you revoke it there.

## Without a key

Garmin Connect also writes to Apple Health on iOS and to Health Connect on
Android, so the [Apple Health](./apple-health.md) and
[Health Connect](./health-connect.md) paths keep working for anyone who prefers
not to create a key. Body Battery, stress and Garmin's sleep score only come
through the Personal API.
