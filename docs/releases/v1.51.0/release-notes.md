Happy New Year! I hope yours started quieter than mine, which began with a changelog that got completely out of hand.

One day on its own rarely tells you much, so this release steps back a bit: what you ate over three months, how you slept next to your sleep apnea device, and what your values did before and after a new medication. It also speaks Turkish now, and it says a lot less. I threw out a pile of text that only explained what you could already see.

And there is an Android app.

## Yes, Android

I put the first version online on Boxing Day and barely told anyone. Call it a shadow drop, or call it me being nervous. This is a real HealthLog app, not the small Sync one: your medications with reminders, your readings, Insights and Health Connect. A widget shows your next dose, and once it is due you can record it right there. A dose you tick without a network is kept on the phone and reaches your server later. Push messages from your server are still missing, so reminders come from the phone itself.

Now I need your help. I don't own an Android phone, so until now the app has only run on emulators. They are patient testers, but not one of them has ever put an app to sleep overnight to save battery, and I hear some real phones are rather good at that. If you have one, especially a Samsung or a Xiaomi, please [install this early version](https://github.com/MBombeck/healthlog-android/releases/tag/v0.2.0-beta.2) and [tell me how it went](https://github.com/MBombeck/healthlog-android/issues). What I'd most like to know is whether a reminder rings while the screen is off, and whether it still does after a restart. "Everything worked" is a great answer too. Please don't trust it with your real medication yet.

Once it is ready for Google Play, it will cost €1.99 there, the same as the iPhone app. That seems only fair to everybody who paid for that one. But nobody should have to pay to get all of HealthLog, and that matters a lot to me. So the source code is public under the PolyForm Noncommercial license, as it is for iOS, and every version will always be there as an APK you can install yourself. It's the same app with nothing held back. If you'd like to support the project, buying it on Google Play will be a nice way to do that. If you'd rather take the APK, please do, that's what it's there for.

## Nutrition and sleep

The nutrients page shows 7, 30 or 90 days, or everything, as your average per logged day against the reference value or your own target. A day without data never counts as zero (#1876).

A sleep apnea device gets four figures per night: usage, AHI, leak and pressure. You enter the whole night in one form, import a CSV file or let a script send it. You can also rate your own night. The rating stays next to the measured one and never changes a score.

## Medications

With a medication due every two to five days, counted from the last dose, 1.50 could take the next dose for the one before, answer "already taken" and store nothing. Ticked on two devices, such a dose could also be stored twice. Both are fixed, apart from rare cases the changelog names under "Known limits". Medications taken daily or every seven days did not lose a dose this way. If you have such a medication, it's worth looking through its history once, because HealthLog can't tell which doses are missing.

After you change the day or time of a dose taken once a week or less often, the next one is no longer shown as due too early. A forgotten dose counted from the last one stays on your list until you take or skip it. Changing a plan no longer asks again for a dose you already took, and a weekly injection and a daily tablet in one medication no longer get in each other's way. If you answer in Telegram, an older button now only ever answers the dose it was sent for.

You can set how many doses you always want at home (#2248), and creams are dosed in applications (#2278).

## Timeline

Pick a week with a new medication, an illness or a life event and press "Before and after". You see the four weeks on either side, and what else happened in that time. It never claims to know why something changed.

## Labs and vaccinations

Lab results and vaccinations can go into Apple Health as a SMART Health Card, signed by your own server (#1437). A lab marker can change its unit together with everything stored under it (#1785). Vaccinations are in the FHIR file now, with the expiry date of the batch (#2056).

If you imported a HealthLog FHIR file with 1.49.0 to 1.50.3, import that same file again after the update, the oldest first. Some records were left out as duplicates.

## New sources

SparkyFitness (#2310), Daylio, openScale, and documents from Google Drive or a folder on your server (#1617). For each source you can switch off single values or keep a range of dates out (#1814).

With HealthLog Sync on Android, readings no longer vanish when an app revises them, and nights that counted too many hours are read again (#2358). That needs version 0.6.1 of HealthLog Sync. Without the permission to read past data, the phone only sends the last 30 days.

## Turkish

A native speaker has read the most important texts, the emergency texts among them. The rest is machine-translated, and a banner says so. The phone apps follow later.

## What will look different

- Readiness is worked out anew and moves more from day to day. The last six weeks are worked out again, older days keep the old method.
- The activity score counts exercise as well as steps (#1963).
- A normal resting pulse is 60 to 100 bpm everywhere.
- A blood pressure reading below the default target range is no longer called too low, down to 90/60, with or without medication.
- Under 18, blood pressure, body fat, steps and sleep are no longer compared with adult target ranges. The alerts for dangerous values still use the adult limits.
- Settings, Modules has six rows instead of twenty-two. Nothing you had on or off changes.

## Updating

Take a backup first. With the `backups` volume the container writes a dump on its own. Stop the old container, and a separate worker, before the new one starts, and let the first start finish: on a large database it can take a minute or longer.

- Updating from 1.43.10 or older? Take a `pg_dump` by hand before you pull.
- Breathing rate samples from Health Connect older than 90 days become hourly averages on the first night, and that can't be undone. Set `DENSE_INTRADAY_RETENTION_ENABLED=false` before you update if you want to keep them.
- SparkyFitness in your own network needs its address in `SPARKYFITNESS_PRIVATE_ORIGINS`.
- A dose you haven't confirmed yet can be reminded once more right after the update.
- Going back to 1.50 means restoring the dump with the 1.50.3 image, not starting the old image on the updated database.

The [changelog](https://github.com/MBombeck/HealthLog/blob/v1.51.0/CHANGELOG.md) has every change, the known limits, each migration and the notes for apps and scripts.

## Thank you

First, thank you to everybody who supports HealthLog on GitHub Sponsors and Buy Me a Coffee, and to @twcau and @hobpy, who both became sponsors since the last big release. You pay for the servers and the push relay, and I still can't quite believe that people do this for something I build in my spare time. The same goes for everybody who bought the iPhone app, tests early versions or simply tells a friend about it.

@paramedya read the 39 most important Turkish texts within half an hour and found a better name for the Coach (#2320). @VocAddict is behind the lab units, the whole eye test, creams and the rating of a night, and tested the Android sync at length. @Gen-X-Jim asked for SparkyFitness, tested it on a running instance and noticed that Oura sleep came a day late (#2310, #2379). @heller-adrian asked for real nutrition analytics and helped shape their design (#1876). @2q2code asked for the minimum stock and tested until the Telegram buttons worked (#2248, #2249). @twcau found the way into Apple Health and planned the sleep apnea part (#1437). @steffenrapp asked for the expiry date of a vaccine batch and suggestions from the address book (#2056, #2040). @Scytheface found out why readings vanished on Android (#2358). @Mannilie noticed the dose that was wrong on past days (#2366).

Code came from @ferges123 (#2028), @michael-bohr (#2307, #2245), @l1137l (#1941), @kim-ip2location (#2250) and @timcappalli (#2315). And thank you to @blubbel42, @TastyComputer, @BloodRedTape, @341-Bishop, @pejotigrek, @AntonPalmqvist, @magicdude4eva, @cwagner223355, @marvin-zhao, @pspallini, @sylvainmetayer, @alexpostnik, @epixdonkey, @ch3funio, @kruemelro, @Cnote43, @jonaslpalma-br, @ardevd and @gunr2171. The changelog says what each of you did.
