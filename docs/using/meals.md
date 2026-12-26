# Meals

HealthLog does not log food. Your food tracker does (Yazio, Cronometer,
MacroFactor and the like), writes into Apple Health or Health Connect, and
HealthLog imports what it wrote. Since 1.50 that includes each meal, not only
the day's totals.

## What you see

- **The day view** lists each meal at its time: its name, or its meal type
  when the tracker sent none ("Meal" when it did not say breakfast, lunch,
  dinner or snack either), with its energy and protein on one line.
- **Insights, Nutrients** lists the last week's meals per day, below the day
  totals. A meal opens to what it held and to what came after it.
- **After the meal** sets heart rate, glucose (with the glucose module on)
  and the symptoms you logged in the 1, 2, 3 or 6 hours after the meal
  against the half hour before it. It is computed on the server, no AI is
  involved, and it shows what was measured after a meal, not why.

Every chart, sum and target reads the day totals. From Apple Health or a
bridge they are what your tracker reported for the day. Health Connect keeps
no day totals, so for it HealthLog adds up the day's meals of one app (the
first in Health Connect's app priority, else the app with the most meals),
so two apps mirroring the same meals are not counted twice. Across sources
the largest day total counts. The meal lists follow the same choice: a day
shows only the meals of the source and app its total counts, so a lunch two
apps both logged appears once and the meals add up to the day's total. All
of this needs the Nutrients module.

## Deleting a meal

Delete a meal from its sheet. It stays deleted even when your tracker sends
it again, however much later; only a file you import yourself (a Health Connect
export) brings it back. A meal your tracker deleted disappears too, and comes back when the
tracker sends it again. Day totals your tracker reported do not change; a day total
HealthLog added up from Health Connect meals is added up again without it. Meal names are encrypted at rest and
travel with your backups, deleted meals included, so a restore keeps them
deleted.

## Where meals come from

- **The iPhone app** reads food entries from Apple Health. A tracker that
  writes a food correlation gives one meal per correlation. One that writes
  loose dietary samples instead (Cronometer, for one) is grouped on the
  phone by app, start, end and food type; such a group becomes a meal only
  when it has a name, energy or a macronutrient. The group's id is a hash of
  those four, so a group that later loses a sample is the same meal, updated.
- **Health Connect**: both the export import and the Android sync read each
  nutrition record as a meal, with its name, meal type and nutrients.
- **A bridge** posts meals with the same `measurements:write` token it uses
  for day totals.

## For developers

`POST /api/nutrition/meals/batch` takes up to 500 meals and deletes. Each meal
carries `externalId` (1 to 200 characters, opaque to the server: a HealthKit
correlation UUID, `hkg:<sha256 hex>` for a group of loose samples, a bridge's
own key), `occurredAt`, optional `endedAt`, an optional `name` (trimmed, at
most 200 characters), `mealType` and `nutrients` keyed by catalog code as
`{ amount, unit }` in the catalog's unit. The same `externalId` again replaces
the meal and answers `updated`, or `unchanged` when nothing differs. An id the
source had deleted through `deletes` comes back the same way
(`nutrition.meal-source-deletions`); one deleted in HealthLog answers
`skipped deleted` for good.

A device may know only part of a meal: a new phone, or one that may no longer
read a nutrient. So every stored meal's result carries `state`, an opaque name
for what the meal now holds, and an entry may carry `replaces`: the `state`
this device last got for the meal, a list of up to four when an answer got
lost, or `null` when it has none. An entry that would take a nutrient or part
of one out of the stored meal is then taken only when it names the stored
state; otherwise it answers `skipped`, reason `would_lose_nutrients`, without a
`state`, and nothing of it is stored. An entry whose amounts are equal or
higher is always taken. Without the field an entry replaces the meal whole
(`nutrition.meal-replaces`). Keep the states on the device that got them, out
of its backups. When an answer got lost, send the same content again before any
other: it answers `unchanged` with the state, or `would_lose_nutrients` when
another device has added to the meal meanwhile. Name a known state only for
nutrients the source reported gone; a device that may no longer read a nutrient
holds the meal back instead.

`upsert_failed` is transient, the same entry may be sent again. `unwritable` is
not: the database refused what this one meal holds, and the others are stored.

A body over 2 MB is refused 413, a
malformed one or more than 500 items 422, and nothing of a refused batch is
stored, so a client may halve the batch and send again.
`GET /api/nutrition/meals`, `DELETE /api/nutrition/meals/{id}` and
`GET /api/nutrition/meals/{id}/after` read and remove meals. Clients gate on
`nutrition.meals` in `GET /api/version`. The full contract is in the OpenAPI
document.
