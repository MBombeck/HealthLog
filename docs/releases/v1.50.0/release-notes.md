1.50 is the first release that came out because the calendar said Saturday, and for once I had no say in it. Most of the month went into making HealthLog look like one app instead of a few dozen pages that each grew up on their own. You will see it everywhere, and if I got it right you will have stopped seeing it by Sunday. There are new things as well: meals, imaging exams, treatment series, a first look at Android sync, and documents the server can read without asking an AI.

![The start page in the light theme](https://raw.githubusercontent.com/MBombeck/HealthLog/v1.50.0/docs/releases/v1.50.0/home-light.webp)

## One app, one look

Until now a row with a line of explanation was taller than one without, the start page kept wider gaps than every other page, and each page had its own idea of how much to explain. 1.50 sets one standard for all of it. A row is 56 px high wherever it stands, whether it holds a switch, a value or a link. Cards are 16 px apart on every page. A dialog has at most two buttons, side by side and equally wide, and the main one is on the right. Buttons and fields come in two heights on a desktop and keep their 44 px on a phone.

There is less to read, too. No page has a subtitle under its title any more; about eighty sentences that repeated the title are gone, and where one explained something useful it now sits behind the (i) beside the title. An empty list is one row with the next step. Settings cards lost their paragraphs and keep one line only where it names a consequence, such as data leaving the server.

Colour is left to what means something. The web app is monochrome like the iPhone app: buttons, switches and the current page are drawn in the text ink on warm neutral surfaces, and the purple is gone. What stays in colour are the score rings, the status colours, chart lines and the red of a delete. A measurement keeps one colour on its page, in the trend row, on the start page and in the list, sleep stages have a palette of their own, and every chart tooltip has the same shape. The HealthLog heart is drawn in the same ink and follows light and dark.

The wording follows. Each area and metric goes by one name per language, the same in the menu, on its page, in notifications and in the doctor report. A percent is written the way your language writes it, and a dose prints the same on the medication card, the emergency card and the timeline.

![The start page in the dark theme](https://raw.githubusercontent.com/MBombeck/HealthLog/v1.50.0/docs/releases/v1.50.0/home-dark.webp)

## The start page

The start page opens with what today asks of you, and on most days that is nothing. A row appears only when it earns its place: a dose past its time or one you can take now, a check-up that is due, a visit today or tomorrow, a source that stopped sending. Every row has the action and "Later". Under Settings > Dashboard you choose which kinds may ask.

Below sit three score tiles, the Health score, last night's sleep score and today's readiness. A ring's colour says its band and nothing else, in a calmer palette that red-green colour blindness can tell apart. A score that is not about today shows a dash and says so.

Then come your values, six tiles to begin with, picked from what you measured in the last 90 days. Once you switch a tile on or off or move it, the tiles are yours and as many as you like. Blood pressure is one tile now, systolic over diastolic. The morning sentence and its three tall cards left the start page; the briefing is on Insights.

## Scores

Insights opens on its scores in one row of equal tiles. A score's own page shows one day at a time: the ring, how many values made it and the 30-day average beside the bars of the last 30 days. Step back a day or tap a bar and the page shows that day. Below, every part of the score is a row with its reading and your usual ("54 bpm, usual 58"), and "Calculation" lists what goes in, with which weight, and where the bands lie.

Readiness, the sleep score and the health score share one band rule: green from 70, yellow from 50. Readiness and the sleep score used to be yellow from 40, so a score between 40 and 49 is red now, in the history too. A readiness built from yesterday's pulse no longer passes as today's; the ring stays empty and the page tells you the last one and its day.

"Recovery" under Insights is called "Device scores": what your WHOOP, Oura or Polar reports, under the device's own name and on its own scale, without a HealthLog band on top.

## Meals

When a food tracker writes into Apple Health or Health Connect, each meal now arrives as a meal, with its time, its name and its own nutrients, beside the day totals. The day view lists a meal at its time, and the nutrients page lists the last week's meals under the totals. Open a meal and you see what it held and what came after it: heart rate, glucose and logged symptoms in the hours after the meal, next to the half hour before. That is worded as "after the meal" and never as a cause.

HealthLog stays an importer. There is no food database, no meal form and no calorie goal. Thanks to @aaronmills1 for laying out what meals as data should be, and what they should not. (#1116)

![The last week's meals under the nutrients](https://raw.githubusercontent.com/MBombeck/HealthLog/v1.50.0/docs/releases/v1.50.0/meals.webp)

## Sleep

The night timeline can lay the night's pulse, HRV, breathing rate, SpO2, skin temperature and room temperature over the sleep stages, two lines at a time, each with its own scale. A line joins only readings that are close in time, so a metric measured a few times a night looks as thin as it is. Thanks to @kruemelro for the idea and the Garmin Connect screenshot that showed how it should look. (#1419)

The charts for blood pressure, resting pulse, HRV, weight and sleep also show what happened around the readings: a medication that started, stopped or changed its dose is a thin dashed line on its day, and an illness is a faint band over its days.

![A night with pulse and HRV over the stages](https://raw.githubusercontent.com/MBombeck/HealthLog/v1.50.0/docs/releases/v1.50.0/sleep-night.webp)

## WHOOP

WHOOP delivers four more things. The band's own sleep debt is stored per night and is the figure on the sleep debt card when you rank WHOOP first for it. The steps of a WHOOP day arrive, a WHOOP workout shows its strain, and the effort zones of a workout are drawn against the maximum heart rate WHOOP holds for you. You don't need to reconnect.

HealthLog also read WHOOP wrong in a few places. A nap no longer stands in for the night on the morning card. A night WHOOP scored as two sleeps is one night again. And the day strain lands on the day it belongs to, not on the evening you fell asleep.

## Android, a first look

The HealthLog Sync app for Android is in testing, and the server side is in this release. It pairs with a QR code under Settings > Integrations ("Connect Android device") and sends new and deleted Health Connect readings, sleep, workouts, meals, hydration and periods in the background. It writes them exactly as the Health Connect export import does, so nothing lands twice.

Readings from Health Connect now say where they came from. The measurement list, the edit sheet and the CSV export name the app that wrote a record and the device that took it, for example Samsung Health on a Galaxy Watch6, and Apple Health rows name their device family the same way. Thanks to @VocAddict, who has been testing the preview and reporting what it shows. ([healthlog-android-sync#7](https://github.com/MBombeck/healthlog-android-sync/issues/7)) The details are in [`docs/integrations/health-connect.md`](https://github.com/MBombeck/HealthLog/blob/v1.50.0/docs/integrations/health-connect.md).

If a source that delivers every day goes quiet, HealthLog tells you once. That covers an iPhone whose Apple Health upload stopped as well as Garmin, Oura, WHOOP, Withings, Google Health, Polar and Nightscout. Each source is judged against its own rhythm of the last two weeks, and the notice, the start page and the source's card agree on who is quiet and since when.

## Mental wellbeing

Each questionnaire is a card now, like a medication: its name and topic, how many questions it has, when you last filled it in and when it is due. A tap opens the first question at once. The card no longer shows your last score, because seeing the previous result right before answering pulls the new answers toward it. Your results and the trend are behind "History" on the card.

The questionnaire answers also stay further away from AI. The health score's wellbeing pillar is built from them, so the score a model gets to read is now put together without that pillar. The score you see does not change.

## Care and your record

Treatment series group visits into one course: six sessions of physiotherapy, a run of radiation, a dental plan. Care > Visits shows each series with "3 of 6" and whether it is running, completed or expired, and a series that is about to run out with sessions left sends one reminder. Thanks to @Cnote43, whose radiation example set out what a series has to answer. (#1113)

Imaging exams have their own place next to lab results. Each MRI, CT, X-ray, ultrasound or mammography is one entry with its day, body part, clinic and your own short conclusion, and the report and pictures are filed against it from the document vault. Thanks to @jonaslpalma-br for describing exactly what an exam needs and for keeping it small. (#1672)

Eye and hearing tests can be tracked like blood results, with ready-made markers for both, which @VocAddict asked for. (#1786) A marker saved without a unit can be given one later. (#1785) The insurance number on the profile works outside Germany, which @mills1975 asked for with the Austrian number in mind. (#1658)

The emergency card can go into Apple Wallet. The pass keeps itself current when an allergy, a medication or your emergency details change, and withdrawing it on the card page stops its QR code at once. How it is signed and what the relay sees is in [`docs/using/emergency-card.md`](https://github.com/MBombeck/HealthLog/blob/v1.50.0/docs/using/emergency-card.md).

Documents are read on the server without any AI. A scanned PDF or a photo goes through text recognition on your own server, and a lab report's values are then read by rule and wait for your review. Until now a scan stayed unsearchable unless an AI provider read it. Thanks to @twcau for asking for exactly this, so the private path is also the easy one. (#1438)

A date can be typed without separators, and the calendar of a date field where an old date is normal jumps by month and year, so 1996 is two choices away. Thanks to @gabteo and @xdadwal. (#1116, #1780)

## The timeline

The timeline ends at today and no longer at the end of the month, which left up to a third of a wide chart as empty future. On the phone a run of extremes is one line: a value that keeps falling used to set a new "lowest in a long while" every few days and bury everything between. A value with no reading in the chosen window is one compact row, and on a very wide screen the timeline grows with the window.

## Medications

A medication's page is calmer. The header is one line, there are four tabs where there were six, and the overview opens with three cards built the same way: today's doses, your intake and the effect. A medication card ends in one row of two buttons in every state. The wizard shows four steps and keeps its count when you pick a cadence.

"Log past doses" records the doses of a range of days at once, for the days you took your medication and did not write it down. It follows the plan, leaves paused days out and never touches a dose that already has an answer. Thanks to @gabteo for asking. (#1116) Every pack can carry its manufacturer, headache is a side effect of its own, and the injection sites you set on a medication now decide where a dose can be logged, which @kruemelro reported. (#1784)

## The Coach and the briefing

The Coach no longer blames a setting when a read comes back empty, and it stopped naming settings the app does not have. It can also say how often you took a medication that has no schedule. Thanks to @stahusta for the report and the log excerpts. (#1817)

The daily briefing no longer ends in a raw `---KEYVALUES---` block in French, Spanish, Italian and Polish, and a briefing on a slow model shows up when it is ready even when the connection gave up first. Thanks to @ferges123 for the analysis and the timings. (#1761, #1499) The briefing can talk about blood glucose, the Coach reads the numbers in a Korean reply correctly, and AI text reaches the screen in the app's own punctuation.

## Simplified Chinese

HealthLog speaks Simplified Chinese. The bundle is complete, the Coach's safety rules were written for Chinese and not translated, and scans and reference ranges printed in Chinese are read. It is machine-translated and says so until a native speaker has reviewed it. All of it is the work of @Remedy233, across six pull requests. (#1528)

## A new first run

A fresh server and every new account get a new first run: one question per page, a step bar on top and "Finish later" in the corner. Afterwards the dashboard shows one "Finish setting up" card with what is still open, and Settings > Account > Setup lists the same rows. The dashboard tour has five steps where it had up to fifteen.

## If you run a server

A fresh instance can only be claimed with its setup token. The first account becomes the admin, and until now whoever reached a newly started public server first got that role. The server prints the token to its log while it has no account, or you set `SETUP_TOKEN` yourself. A server that already has an account is not asked.

Admin accounts need a second factor: an authenticator app, a security key or a passkey. The policy is on by default with a grace period of 14 days from the update, and you can change both under Admin > General settings. [`docs/ops/mfa-enforcement.md`](https://github.com/MBombeck/HealthLog/blob/v1.50.0/docs/ops/mfa-enforcement.md) has the details.

A sign-in now ends a fixed time after it began: 90 days in the browser, 180 days in the iPhone app and for an MCP connection. Nobody is signed out of the app by the update; a browser session that began more than 90 days ago signs in once more. The audit log is append-only for the database role the app runs as.

Every secret can come from a file (`<NAME>_FILE`), so Docker secrets and a Vault agent work without a wrapper ([`docs/self-hosting/secrets.md`](https://github.com/MBombeck/HealthLog/blob/v1.50.0/docs/self-hosting/secrets.md)). The hourly import limit is yours to set with `IMPORT_RATE_LIMIT_PER_HOUR`, which @camiracode asked for. (#1638) There is a guide for a Google Drive folder as the Health Connect source, thanks to @341-Bishop. (#1617) And every night the coming release is published as `:nightly`, when its tests are green ([image channels](https://github.com/MBombeck/HealthLog/blob/v1.50.0/docs/self-hosting/channels.md)).

If you write against the API: `GET /api/version` names every new capability in `features`, and the OpenAPI document has the routes. `GET /api/onboarding/extras` is deprecated and goes in 1.52 at the earliest.

### Updating

Take a backup first. With the `backups` volume the container writes a dump before it migrates; without it, run `pg_dump` yourself. Twenty migrations run on the first start, 0562 to 0584 (0571, 0576 and 0581 are not part of this update). Almost all of them only add tables and columns. 0562 merges Apple Health workouts that were stored twice, once from the app and once from an export.

Stop the old container before the new one starts, because the job queue moves its own schema forward and an old container beside it refuses to queue anything. Going back to 1.49 means restoring the dump you took before updating. Apple Wallet passes need HTTPS and a reverse proxy that lets `/api/wallet/apple/v1/` through without a login of its own.

The full list is in the [changelog](https://github.com/MBombeck/HealthLog/blob/v1.50.0/CHANGELOG.md), and the operator detail is in [`docs/ops/deploy.md`](https://github.com/MBombeck/HealthLog/blob/v1.50.0/docs/ops/deploy.md#v1500-notes) under "v1.50.0 notes".

## Thank you

A lot of this release started with one of you. @Remedy233 translated a whole language and then kept going. @VocAddict tested the Android app while it was still unfinished and reported what it did, with the day names, the Garmin history import and the Google Health connect on the side. @gabteo, @aaronmills1, @Cnote43 and @jonaslpalma-br each described a feature so precisely that building it was mostly a matter of following along. @twcau, @kruemelro, @ch3funio, @mills1975, @xdadwal, @341-Bishop and @camiracode asked for things that are in this release. @stahusta, @ferges123, @shahonseven, @Tucubanito07 and @Gen-X-Jim sent reports with enough detail to go straight to the cause.

Thank you as well to everyone who supports the project through GitHub Sponsors and Buy Me a Coffee. The push relay runs on that, and I do not take it for granted.

1.51 comes on the first Saturday of January.
