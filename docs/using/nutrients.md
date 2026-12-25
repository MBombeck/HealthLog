# Nutrients

Under **Insights**, **Nutrients**, HealthLog shows what your food tracker,
Apple Health or Health Connect sends. It does not log food itself.

## One range for the page

The range in the page head (7, 30 or 90 days, or **All**) applies to every
card. Each card shows the **mean per logged day** of that range with one
short label under it:

- the share of your own target, if you set one, else of the EFSA reference;
- for sodium and caffeine, and for any limit you set, the days over it;
- for alcohol, the days with any;
- with fewer than seven logged days, only the number of days. A mean over a
  few days says little about usual intake, so it gets no share.

On **All**, bars fold into weekly means past 90 days and monthly means past
two years. A week's bar is the mean of the days logged in it.

## Which days count

- A day without data is missing, never zero intake. A day logged as zero
  (no coffee) counts.
- Today is still running and counts once it is over.
- **Logged** counts against the days with any nutrition data, so a nutrient
  your tracker rarely sends shows up as rarely sent instead of as a low mean.
  Water, caffeine and alcohol count every day from their first logged day.
- When several apps send the same day, the largest day total counts; water
  entered by hand and taken supplements add on top. **All values** on a
  nutrient's page names the source that counted each day. Behind Health
  Connect it also names the app whose meals were summed, which matters when
  two apps write the same meals.

## Reference and target

References are the EFSA dietary reference values for adults, in every
language. Your own target, set on a nutrient's page once a day is logged,
replaces the reference for the share and the chart line; the reference stays
listed beside it.
**Energy shares** compare carbohydrates (45 to 60 %) and fat (20 to 35 %)
with the EFSA ranges and give protein per kilogram of your latest weight
(EFSA: 0.83 g/kg).

## For developers

`GET /api/nutrients?days=N` and `GET /api/nutrients/daily?nutrient=<code>&days=N`
take up to 3650 days and carry the same `summary` the page shows, with
`effectiveTarget` (own target, else reference). Each day of the daily series
carries `logged` and `partial`. The MCP tool `get_nutrients` returns the same
summary.
