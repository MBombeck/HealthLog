<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-readme-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="public/logo-readme.svg" />
    <img src="public/logo-readme.png" alt="HealthLog logo" width="120" height="120" />
  </picture>
</p>

<h1 align="center">HealthLog</h1>

<p align="center">
  <strong>Self-hosted health tracking that syncs your devices and keeps the data on your own server.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-PolyForm--Noncommercial--1.0.0-blue.svg" alt="License: PolyForm Noncommercial 1.0.0" /></a>
  <a href="https://github.com/MBombeck/HealthLog/releases"><img src="https://img.shields.io/github/v/release/MBombeck/HealthLog?sort=semver&color=success&cacheSeconds=60" alt="Latest release" /></a>
  <a href="https://github.com/MBombeck/HealthLog/actions/workflows/integration.yml"><img src="https://img.shields.io/github/actions/workflow/status/MBombeck/HealthLog/integration.yml?branch=main&label=CI" alt="CI status" /></a>
</p>

<p align="center">
  <a href="https://healthlog.dev">Website</a> |
  <a href="https://demo.healthlog.dev">Live Demo</a> |
  <a href="https://docs.healthlog.dev">Documentation</a> |
  <a href="https://apps.apple.com/app/id6769501341">iOS App Store</a> |
  <a href="https://testflight.apple.com/join/bucuTBpa">iOS TestFlight</a> |
  <a href="https://github.com/MBombeck/healthlog-android">Android App</a> |
  <a href="https://github.com/MBombeck/healthlog-android-sync/releases/latest">Android Sync App</a>
</p>

HealthLog is a health record you run yourself. It collects weight, blood pressure, pulse, glucose, sleep, mood, cycle, labs and medications from the devices and apps you already use, puts them on one timeline, and keeps them in a Postgres database on a NAS, homelab or small VPS of yours. It is a web app you can install on any phone or desktop, with native iOS and Android apps and a lightweight Android sync app beside it.

It is for people who track their health over years, often with a condition and several devices, and who would rather not hand that history to a vendor cloud. One `docker compose up` starts it, there is no subscription, and you can export everything.

The [live demo](https://demo.healthlog.dev) is a working install with sample data. Sign in with `demo` / `demo123demo123`.

<p align="center">
  <a href="https://healthlog.dev/#intro"><img src="docs/assets/intro-loop.webp" alt="A silent loop from the intro film: the dashboard in dark and light with its score rings and tiles, the day panel of a weight reading, a dose taken on the medication cards, the daily briefing and the vitals with their typical ranges, and the timeline over a year" width="100%"></a>
</p>

<p align="center"><a href="https://healthlog.dev/#intro"><strong>Watch the 1-minute intro</strong></a> (on healthlog.dev)</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/timeline-dark.jpg" /><img src="docs/assets/timeline-light.jpg" alt="Timeline: life events, conditions, medications, vaccinations, labs and cycles on one time axis, above blood pressure, weight and resting heart rate" width="32%"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/day-panel-dark.jpg" /><img src="docs/assets/day-panel-light.jpg" alt="Blood pressure insights with the day panel open: what was running that day, its values and scores" width="32%"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/sleep-night-dark.jpg" /><img src="docs/assets/sleep-night-light.jpg" alt="A night's sleep stages in order, with pulse and HRV drawn over them" width="32%"></picture>
</p>
<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/medications-dark.jpg" /><img src="docs/assets/medications-light.jpg" alt="Medication cards with the next and last intake, adherence over 7 and 30 days, and the buttons Skip and Take" width="32%"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/labs-dark.jpg" /><img src="docs/assets/labs-light.jpg" alt="Lab results with reference ranges and trend sparklines" width="32%"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/meals-dark.jpg" /><img src="docs/assets/meals-light.jpg" alt="Meals imported from a food tracker, listed per day with their energy and protein" width="32%"></picture>
</p>

## What it does

| Area     | What is there                                                                                                                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Track    | Weight, blood pressure, pulse, glucose, sleep with a night timeline, workouts, meals, mood, symptoms, cycle, and medications with reminders on every device.                                               |
| Record   | Labs, vaccinations, allergies, conditions, visits, imaging and an encrypted document vault.                                                                                                                |
| Sync     | Withings, WHOOP, Oura, Polar, Strava, Garmin, Google Health, Nightscout and SparkyFitness; Apple Health through the iOS app, Health Connect through the Android app or Android sync app; and file imports. |
| Share    | A doctor-report PDF, an emergency card, time-limited links for a clinician, a calendar feed, a read-only FHIR R4 API and an MCP server.                                                                    |
| Insights | Scores, trends and correlations computed on your server. A daily briefing and a coach are optional, with your own key, a ChatGPT subscription or a local model.                                            |
| Host     | Two containers, the app and Postgres 18, for `amd64` and `arm64`. No telemetry, no HealthLog cloud, no subscription.                                                                                       |

A household shares one install: invites for people with their own login, and managed profiles for someone without one, such as a child or a parent.

The app comes in 12 languages. The [feature tour](https://docs.healthlog.dev/features/) and the [integration guides](https://docs.healthlog.dev/guides/integrations/) have the detail.

### What it is not

HealthLog is not a medical device. It records, charts and exports what you give it, and it does not diagnose, treat or advise treatment; the AI texts say where a value sits, never what you have. It is not a hosted service: there is no HealthLog cloud, no account with us, no ads and no tracking. And it is not built to sell or run a clinic on; the license is noncommercial.

## How it works

Two containers: the Next.js app, which also runs the background jobs, and Postgres 18. Notes, documents, questionnaire answers, AI texts and every stored credential are encrypted with AES-256-GCM before they reach the database. One exception: the figures a Coach answer used, and a note it suggests, are stored beside the answer unencrypted. AI is off until someone configures a provider, and a local endpoint keeps those requests on your network. The iOS and Android apps talk to the same API as the browser, and your server stays the only database. The [diagrams](docs/diagrams/README.md) show the data flow, the self-hosting topology and the security model.

## Quick start (Docker Compose)

You need Docker with Compose. On the host:

```bash
git clone https://github.com/MBombeck/HealthLog.git && cd HealthLog
cp .env.example .env

# Three secrets, each 32 random bytes as hex:
echo "POSTGRES_PASSWORD=$(openssl rand -hex 32)" >> .env
echo "ENCRYPTION_KEY=$(openssl rand -hex 32)" >> .env
echo "API_TOKEN_HMAC_KEY=$(openssl rand -hex 32)" >> .env

docker compose up -d
```

Open `http://<host>:3000`. A fresh instance first asks for its setup token, which the app prints to its log (`docker compose logs app | grep "\[setup\]"`); the first account you register with it becomes the admin, and onboarding walks you through the rest. The image comes pre-built for `amd64` and `arm64` from [GHCR](https://github.com/MBombeck/HealthLog/pkgs/container/healthlog). `curl -s http://localhost:3000/api/version` shows which version is running.

If you open it over plain HTTP (LAN, NAS), the sign-in also needs `echo "SESSION_COOKIE_SECURE=false" >> .env` and another `docker compose up -d`. The iPhone app, HealthLog Sync, passkeys and browser push only work over HTTPS.

Keep a copy of `ENCRYPTION_KEY` somewhere other than this host. Without it the encrypted data cannot be read, and a database backup does not contain it.

Behind a TLS reverse proxy (Caddy, Traefik, Nginx, Coolify), leave `SESSION_COOKIE_SECURE` unset and set `NEXT_PUBLIC_APP_URL` and `APP_URL` to the public address. The [self-hosting guide](https://docs.healthlog.dev/getting-started/self-host-in-10-minutes/) covers that, and Unraid, Portainer and TrueNAS have [their own pages](https://docs.healthlog.dev/self-hosting/portainer-and-unraid/). Every variable is in the [environment reference](https://docs.healthlog.dev/reference/environment-variables/).

Your data lives in the `postgres-data` volume. The app takes a database dump every night and before every migration into the `backups` volume, and can also send encrypted backups to an S3-compatible bucket. [Backups](https://docs.healthlog.dev/guides/backups/) explains both and how to restore.

## Updating

A feature release comes on the first Saturday of every month, fixes on the other Saturdays when there are any. Only a security problem, data loss or a broken install gets a release in between. `:latest` is the newest release; [Image channels](docs/self-hosting/channels.md) describes `:edge` and `:nightly` for anyone who wants a change earlier.

To update, take a backup, run `docker compose pull && docker compose up -d`, and check `/api/version`. Migrations run on start and only go forward. Read the [release notes](https://github.com/MBombeck/HealthLog/releases) first; [Updates and deploy](https://docs.healthlog.dev/guides/updates-and-deploy/) covers pinning a version and going back, and [the release policy](docs/contributing/release-policy.md) has the full rule.

## Privacy and security

HealthLog sends no telemetry. The server makes three requests on its own (an update check, a password breach check and a geolocation lookup for sign-ins), and each can be switched off. Anything else that leaves the host is something you set up: a sync, an AI provider, a weather location, the push relay.

Measurement values, lab values, medication names and mood scores are stored unencrypted so the server can chart and search them, so the database volume and its backups need the same care as the host. Sign-in works with passkeys and a second factor or through your own OIDC provider. The [security overview](https://docs.healthlog.dev/security/overview/) has the rest, and [SECURITY.md](SECURITY.md) says how to report a vulnerability.

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/MBombeck/HealthLog/badge)](https://scorecard.dev/viewer/?uri=github.com/MBombeck/HealthLog) [![REUSE status](https://api.reuse.software/badge/github.com/MBombeck/HealthLog)](https://api.reuse.software/info/github.com/MBombeck/HealthLog) [![Release images signed with Sigstore](https://img.shields.io/badge/release_images-signed_with_Sigstore-2a6db2)](SECURITY.md#verifying-a-release)

- Public hosts score A+ on [Mozilla HTTP Observatory](https://developer.mozilla.org/en-US/observatory/analyze?host=demo.healthlog.dev) and [Qualys SSL Labs](https://www.ssllabs.com/ssltest/analyze.html?d=demo.healthlog.dev); the push relay is TLS 1.3 only.
- What the code defends against, and what it leaves to the operator: the [threat model](docs/security/threat-model.md).
- Build provenance: the [push relay](https://github.com/MBombeck/healthlog-push) is built at [SLSA Build Level 3](https://slsa.dev/spec/v1.0/levels#build-l3); HealthLog release images reach it from v1.49.1.
- Checking a release image's signature, provenance and SBOM: [SECURITY.md](SECURITY.md#verifying-a-release). Third-party licences and the policy for new dependencies: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## iPhone, iPad and Android

The [HealthLog Companion App](https://apps.apple.com/app/id6769501341) is on the App Store, built on the same API as the web app: two-way Apple Health sync, medication reminders you can answer from the lock screen, and an on-device coach on iPhones with Apple Intelligence. The source is at [MBombeck/healthlog-iOS](https://github.com/MBombeck/healthlog-iOS).

It has an iPad layout with a sidebar and a timeline of medications, symptoms, seizures, labs and measurements. New builds go to [TestFlight](https://testflight.apple.com/join/bucuTBpa) first and to the App Store once they have been tested against the current server release. The app also works with the optional push relay. Apple only delivers pushes to the App Store app when they are signed with the publisher's key, which a self-hosted server does not have. The relay fills that gap: your server seals each notification for one device, the relay passes it to Apple and cannot read it. It is run by the project on donations, free for private and household use, off until an admin turns it on, and open source at [MBombeck/healthlog-push](https://github.com/MBombeck/healthlog-push). The [push relay guide](https://docs.healthlog.dev/guides/push-relay/) and the relay's [privacy notice](https://push.healthlog.dev/privacy) list what it sees.

In the App Store it costs €1.99 once, which covers Apple's yearly developer fee. TestFlight is free and gets new builds first, and you can build the app from source.

[HealthLog for Android](https://github.com/MBombeck/healthlog-android) is an early version for Android 9 and later. It covers medications, charts and scores, the document vault, doctor reports and the optional coach, syncs 35 data types from Health Connect with a server from 1.51.0 on, and has a widget with the next dose. So far it has only been tested on emulators, so please do not rely on it as your only medication reminder. Reminders come from the phone itself; your server cannot send it push messages yet. It speaks English, German, Spanish, Korean, Dutch, Russian and Simplified Chinese. The signed APK is on its [releases page](https://github.com/MBombeck/healthlog-android/releases/latest). On Google Play it will cost €1.99 later; the source and the APK stay free. The same Health Connect sync is built in, so one of the two apps is enough.

If you only want background Health Connect syncing while keeping everything else in the web app, [HealthLog Sync](https://github.com/MBombeck/healthlog-android-sync) is a small app that does only that. It is installed as an APK from its [GitHub releases](https://github.com/MBombeck/healthlog-android-sync/releases/latest), and needs Android 9 or later and a server from 1.50.0 on. It syncs weight, blood pressure, heart rate and HRV, oxygen saturation, glucose, sleep with its stages, workouts, steps, hydration, cycle days and meals with their nutrients. With a server from 1.51.0 on it also brings more detail for workouts, skin temperature, resting energy and, if you allow it, screen time. Screen time comes only from HealthLog Sync, not from the full app. To pair, you open Settings, Integrations in HealthLog on the web and scan the QR code it shows, or, with HealthLog open on that phone, tap "Open app" or copy the address and the one-time code into the app; the app gets a token that can only send Health Connect data and read the sync settings. It has no charts of its own, so you look at your data in the web app.

### Help us get HealthLog on Google Play

Google wants at least 12 testers for 14 days before an app can go public. If you have an Android phone, please join the [test group](https://groups.google.com/g/healthlog-android-beta) with the Google account you use in the Play Store. HealthLog Sync comes first. I'll post the install link in the group as soon as Google has approved the test. Until then you can use the APK from the releases page of [HealthLog Sync](https://github.com/MBombeck/healthlog-android-sync/releases/latest) or [HealthLog for Android](https://github.com/MBombeck/healthlog-android/releases/latest).

## Help and contributing

Questions go to [Discussions](https://github.com/MBombeck/HealthLog/discussions), bugs to [Issues](https://github.com/MBombeck/HealthLog/issues). [Reporting a problem](https://docs.healthlog.dev/support/) shows how to copy the redacted support info that makes a report useful. Pull requests are welcome; [CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the branch model and [translations](CONTRIBUTING.md#translations). The API contract for clients is [`docs/api/openapi.yaml`](docs/api/openapi.yaml).

Anything that does not fit a public thread can go to `hello@healthlog.dev`; security problems go to `security@healthlog.dev` as described in [SECURITY.md](SECURITY.md).

If HealthLog is useful to you, [GitHub Sponsors](https://github.com/sponsors/MBombeck) and [Buy Me a Coffee](https://buymeacoffee.com/mbombeck) pay for the servers, the push relay and the Apple developer account.

## Thanks

HealthLog started as something I built for myself. That it has turned into a project other people use, care about and help shape still surprises me, and I am grateful for every part of it.

Thank you to everyone who sent code that shipped: [@TimonBed](https://github.com/TimonBed), [@Antiheld86](https://github.com/Antiheld86), [@BernhardBuckel](https://github.com/BernhardBuckel), [@balajiv113](https://github.com/balajiv113), [@aucun6352](https://github.com/aucun6352), [@mathewcsims](https://github.com/mathewcsims), [@muhdusama](https://github.com/muhdusama), [@ferges123](https://github.com/ferges123), [@michael-bohr](https://github.com/michael-bohr), [@l1137l](https://github.com/l1137l), [@kim-ip2location](https://github.com/kim-ip2location) and [@timcappalli](https://github.com/timcappalli).

Thank you to everyone who opened an issue, asked a question in the discussions or wrote me an email, and especially to [@lutzkind](https://github.com/lutzkind), [@HercoGC](https://github.com/HercoGC), [@mills1975](https://github.com/mills1975), [@sreeramachandramurthy](https://github.com/sreeramachandramurthy), [@CritLoren](https://github.com/CritLoren), [@mbreitkreuz](https://github.com/mbreitkreuz), [@k-nacion](https://github.com/k-nacion), [@NebuPookins](https://github.com/NebuPookins), [@Nazza01](https://github.com/Nazza01), [@Cnote43](https://github.com/Cnote43) and [@juliaanvaneijndt](https://github.com/juliaanvaneijndt), whose reports shaped HealthLog again and again. Most of what got better in the last months started with someone describing what went wrong for them, often with a log, a screenshot and a second try when the first fix was not enough.

And thank you to everyone who supported the project with a coffee or by buying the iPhone app. I don't name anyone here, but I read every message that comes with it. It tells me that HealthLog is worth the evenings.

<a href="https://github.com/MBombeck/HealthLog/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=MBombeck/HealthLog" alt="Contributors to HealthLog" />
</a>

Every merged pull request keeps its author's name on the commit, so the [contributor graph](https://github.com/MBombeck/HealthLog/graphs/contributors) is the full list. Release notes name the people whose work is in that release, including anyone who found the defect without sending the fix.

## License

HealthLog is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE): free to use, self-host and modify for noncommercial purposes. Commercial use needs a separate agreement; open an issue or get in touch through [healthlog.dev](https://healthlog.dev). Releases up to and including v1.15.18 were published under AGPL-3.0 and remain available under that license. The push relay is a separate project under Apache-2.0.
