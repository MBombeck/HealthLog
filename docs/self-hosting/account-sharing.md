# Sharing a health record with another account

Two accounts on the same instance can be connected so that one of them
can open the other's health record. A parent and an adult child, two
partners, somebody keeping an eye on a relative's blood pressure — the
case this exists for is a household, not an organisation.

Since v1.37.0 there is a second arrangement beside it: a **managed
profile**, a health record for somebody who has no account at all. That
half is described further down, under "Records with no login".

This page describes what these arrangements do, what they deliberately do
not do, and which of the instance's existing trust properties they leave
exactly as they were.

## The shape of it

One account **shares**; the other is **given access**. In the code and in
the settings copy these are the owner and the person they invited.

- The owner opens **Settings > Shared access** and invites somebody by
  the username or e-mail address that person signs in with. They need an
  account on this instance already; there is no invite-by-e-mail flow.
- **The invitation confers nothing.** Until the other person accepts it,
  it is an offer sitting in their own settings. Being handed read access
  to somebody's health record is not something the product imposes
  silently, and the acceptance — with its timestamp and the accepting IP —
  is what the row records.
- Once accepted, the record shows up in that person's user menu under
  "Open a record". Opening it reloads the app into the owner's record.
- A banner across the top of every page names whose record is open and
  what the access admits, with a button back to the person's own. It is
  loud on purpose: somebody who forgets they are switched will log their
  own reading into another person's record, and there is no undo for an
  entry that was never theirs.
- Either side can end it at any time. The owner withdraws access; the
  other person hands it back. Both are one click with no second factor
  and no typed confirmation — reducing access must never be harder than
  granting it was.

## What the other person can and cannot do

An invitation carries two answers: how much of the record it opens, and
what may be done inside it.

### How much of the record

Either the entire record, which is what sharing has always meant and what
every grant written before v1.37.0 carries, or a set of named sections
chosen when the invitation is written:

| Section           | What it covers                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Readings          | Weight, blood pressure, pulse, glucose, sleep, workouts and custom metrics                                                   |
| Medications       | The medication list, its schedules, doses taken, side effects and stock                                                      |
| Lab results       | Lab results, the analytes behind them, and imaging exams                                                                     |
| Health background | Allergies, family history, the facts in the health profile, visits and the practices behind them, and the vaccination record |
| Illness           | Illness episodes and the day logs kept under them                                                                            |
| Mood and mind     | Mood entries, the mental-health questionnaire history and the values listed below                                            |
| Cycle             | Cycle tracking and the values listed below                                                                                   |
| Documents         | Everything in the document vault                                                                                             |

A section that was not shared is refused exactly the way a record nobody
shared is, so the shape of what was held back is not readable from
outside. Inside a section that WAS shared nothing is redacted. The
invitation screen says this in as many words, because a note or a document
name inside one section can be about any other.

Some values are stored among the readings and belong to another section.
They are shared with that section, not with Readings:

| Value                                                                              | Shared with   |
| ---------------------------------------------------------------------------------- | ------------- |
| Questionnaire totals (PHQ-9, GAD-7, WHO-5, SCI), State of Mind and mindful minutes | Mood and mind |
| Menopausal state and bleeding after menopause                                      | Cycle         |

Somebody who was given Readings alone does not find them in the list, the
charts, the day, the personal records or the source comparison, does not see
a check-up that watches one of them, and cannot add one. To see them the
other person needs both sections, Readings and the one in the table. Before
1.50.3 Readings alone opened them too; a grant written then follows the table
as well, with nothing to change.

The readiness HealthLog computes each night is stored among the readings too.
It blends the mood with resting pulse, HRV and sleep, so only somebody who
was given the entire record sees it. The recovery a device measured (WHOOP,
Oura, Polar) is a reading and is shared with Readings.

Aggregate surfaces (the dashboard overview, the health score, the daily
digest, every insight) read across sections, so a grant naming sections
never opens one. A figure derived from part of a record reads as a figure
about the person, and it would not be one. Whole-record grants do not all
open them equally either. The daily digest and the dashboard's snapshot
answer at read, and they carry the health score with its parts and the
owner's briefing as it stands today. The score's own page, the
dashboard's summary and the insights need manage.

A stored scope never grows. A section added by a later release is not in
a set somebody ticked before it existed.

### What may be done inside it

Three levels, fixed when the invitation is written. Raising one means
revoking and inviting again, because widening a grant in place would carry
a consent the other person never gave.

| Level  | Adds                                                                                                                                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read   | Read what the grant opens, and change nothing.                                                                                                                                                                                |
| Write  | Add entries: a reading, a lab result, an analyte, an illness entry, a side effect, a medication, marking a dose taken or skipped, a visit, a practice, and a vaccination dose. Editing, deleting and restoring stay with you. |
| Manage | Change and remove entries, including ones the owner wrote; record the health background; read the insights generated from the record. Always the entire record.                                                               |

Some entries are creates only **manage** reaches, and the split runs by
entry rather than by section: an allergy, a family-history entry, a mood
entry, a screener, a cycle day, a water entry and a preventive-care
reminder are all created at manage, in sections a write grant can
otherwise add to. Nothing in the document vault is writable at any level
of a grant between two accounts; the guardian of a managed profile is the
one exception, described under "Records with no login".

One entry needs two sections rather than a higher level. Planning the
booster a vaccination suggests files it as a preventive-care reminder,
which lives under Readings, so a grant that opens Health background alone
logs the dose and is refused the booster. Logging the dose is unaffected
either way, and the app does not offer the booster to a grant that cannot
plan it.

Offering **manage** asks the owner for a fresh second factor if they have
one enrolled, which makes it a browser-only act either way: a Bearer
caller is refused before anything else happens and told to use a browser.
Accepting it has no such restriction. Manage never carries a section
scope, because "they can do anything, but only to part of you" promises a
boundary an edit cannot keep.

Everything a manager does is written to the trail under their own name,
with a verb naming the act rather than a generic "made a change".

**Nothing about the account around the record.** This is the line the
whole feature is built on, and it is drawn on the server:

| Not reachable                                                                        | Why it would matter                                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Password, passkeys, second factor, recovery codes                                    | Silent takeover, surviving any revocation                                |
| Sessions, trusted devices, sign-out-everywhere                                       | Ending or enumerating the owner's logins                                 |
| API tokens, the MCP connector                                                        | A durable credential that outlives the access                            |
| Connected services (Withings, WHOOP, Google Health, Polar, Oura, Strava, Nightscout) | Re-pointing a sync, or feeding somebody else's wearable into this record |
| Notification channels and push devices                                               | The owner's health alerts redirected to another phone or chat            |
| Full exports, the encrypted archive, clinician share links                           | A one-click copy of everything, or a new door that outlives the access   |
| Asking an AI provider anything                                                       | AI processing of the owner's data, under the owner's own consent         |
| Modules, thresholds, units, the record's language and timezone                       | Configuration of the account, not content of the record                  |
| Sharing itself                                                                       | Inviting somebody else, widening the access, or passing it on            |
| Locale, theme, dashboard layout                                                      | Presentation belongs to the person, not to the record                    |

One export is the exception, and it is deliberate: the doctor report
(`POST /api/export/health-record`) answers at manage on a whole-record
grant. It renders a prepared artefact from a selection the caller declares
rather than handing the record over whole, which is the difference the row
above is drawing. The full exports and the passphrase-encrypted archive
stay with the owner.

This table is about a grant between two accounts. A managed profile is
the one place where some of it is deliberately different, because a record
with no login has nobody else to keep its own configuration: see "Records
with no login" below for exactly which part of it a guardian may reach.

The last two rows are worth a sentence each. Sharing is not
transferable: somebody given access cannot invite a third person, cannot
raise their own level, and cannot hand it on. And display preferences
stay with the person at the keyboard, so reading somebody else's record
does not change your own theme, language or dashboard.

The AI row is the one that looks arbitrary and is not. Server-managed AI
features send the record's data to a provider under a consent the record's
OWNER gave, for their own use. Somebody else triggering that would create
a consent-shaped act the owner never made. So a manage grant can READ
insights that were already generated, and nothing a delegate does at any
level causes an outbound provider call or queues a generation job. The
owner's own path is unchanged and is the control that proves the
difference.

These are not checks that a page forgot to render. Every route in the
product refuses by default while a browser is acting on another account;
a route becomes reachable only by declaring it, and the set of declared
routes is frozen by a test.

## Revocation, and what it cannot undo

Ending access takes effect on the other person's **next request**, not at
their next login. The grant is checked against the database on every
single request, so there is no cached verdict to wait out. If their
browser is sitting inside the record when the owner ends it, the same
database transaction puts that browser back into its own account — they
land at home rather than on a wall of refusals.

What revocation cannot do is take back what was already seen. A person
who had read access could have read, remembered, screenshotted or written
down anything in the record. The product can close the door; it cannot
reach through it. Nothing in the interface implies otherwise, and neither
does this page.

Ending access never deletes the record of it. The row stays with the
dates and with who ended it, because "who had access, from when to when,
and who ended it" is a question a deleted row cannot answer. Re-inviting
the same person creates a new row beside the old one.

## Records with no login

A **managed profile** is a health record for somebody who does not sign
in: a child, or an adult who is cared for. It is a real account row with
no password, no passkey and no e-mail address, and it is never presented
as something to log in as.

- It is created from **Settings > Shared access**, under a fresh second
  factor. A passkey counts as one: a guardian who signs in with a passkey,
  or confirms it in the dialog the app opens, gets through. An account with
  neither a second factor nor a passkey is refused rather than waved
  through, because the act creates a permanent management relationship
  over a person who cannot object to it.
- Creation takes a display name, optionally a real date of birth, and the
  language and timezone the record's own days and reminders are measured
  in. A year on its own is never turned into the first of January. The
  language belongs to the record, not to the guardian reading it, so the
  guardian's own screens stay in their own language.
- The creator becomes the first **guardian** in the same transaction, over
  an ordinary accepted MANAGE grant with the profile as grantor. If either
  half fails, neither happens: there is no window in which the profile
  exists with nobody looking after it.
- A second guardian is invited and accepts exactly like any other
  invitation. An accepted guardian grant does not expire; the invitation
  token still can.
- **A managed profile can never be left guardian-less.** Revoking,
  handing back, deleting a guardian's own account and deleting the
  profile all take the same lock on the profile and re-check the count
  inside it, so two people cannot both leave at once. The last guardian is
  refused, with a message naming the two ways out: add another guardian,
  or delete the profile under a fresh second factor. Deleting the profile
  deletes everything recorded for it.
- **A guardian's share links leave with them.** A clinician share link a
  guardian made for the profile rests on their access: it stops working when
  they are removed, step away, or delete their account or its data. It also
  ends when that guardian changes their password or has their account reset,
  like every link they made for themselves. Links the other guardians made
  keep working. The update that introduced this also revoked the links of
  guardians who had left before it, and any link on a managed profile whose
  maker the audit log no longer names; a guardian makes a new one.
- **A guardian can do everything the profile's owner could.** Inside the
  profile, every setting, every entry and its correction or deletion, imports,
  exports, share links for a doctor, the profile's AI setup and its activity
  log work for the guardian, and the activity log names the guardian who acted.
  A few things are deliberately not part of it:

  | Stays with the guardian's own account                                 | Why                                                                                              |
  | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
  | Passkeys, second factor, sessions, signed-in devices, password, email | They are the guardian's identity. A profile has no login of its own.                             |
  | API tokens, MCP tokens, per-medication ingest tokens                  | A token signs in as the account. One minted for a profile would give it a login of its own.      |
  | The push registration of a phone or browser                           | The device is the guardian's. The profile's reminders reach guardians through guardian alerts.   |
  | Deleting or erasing an account, and who may open it                   | Done from the profile's card in the guardian's own settings, where the last-guardian rule holds. |
  | The decision after a handover                                         | It belongs to the person, once they have a login.                                                |

- A guardian may keep that record's settings: modules, units, thresholds,
  its language and timezone, and its notification preferences. A guardian
  can also connect and disconnect the record's Withings, WHOOP, Oura, Polar,
  Strava and Google Health from its integrations page; the data lands in the
  profile's record, and a profile without its own provider app uses the
  guardian's. Sync, the connection test, provider credentials, Nightscout
  and Dawarich follow the rule above: the guardian runs them for the profile
  as its owner would.
- **Its document vault is the guardian's to run.** A guardian uploads into
  the profile's vault from their own account, with no second login, and
  manages what is there:

  | In the profile's document vault                                           | A guardian                                     |
  | ------------------------------------------------------------------------- | ---------------------------------------------- |
  | Upload a file, with the same types and size limit as the owner's upload   | Yes                                            |
  | List, open and download                                                   | Yes                                            |
  | Rename, change the type or date, link to an episode, a visit or a dose    | Yes                                            |
  | Delete, and restore from Recently deleted                                 | Yes                                            |
  | Read it with AI: suggest details, summarise, read the values, search, ask | Yes, under the profile's AI settings           |
  | Correct and confirm the values read from it into the profile's records    | Yes                                            |
  | Delete now from Recently deleted                                          | No; the daily purge removes it after the grace |
  | Share links, imports from Paperless-ngx or Papra                          | No                                             |

  The document belongs to the profile: it counts against the profile's
  storage quota, never the guardian's, it travels with the profile's record
  in an instance backup, and the profile's activity log names the guardian
  as the one who added, changed, deleted, restored, read or confirmed it.
  Confirmed values become the profile's lab results (or conditions, or
  medications), never the guardian's. Every AI read, automatic or on
  request, follows the profile's own AI settings and consent: the profile
  needs its own consent for a provider that leaves the server, the
  guardian's consent does not stand in for it, and the read uses the
  provider source the guardian chose for the profile (below). Automatic reading
  is off on a new profile, so an upload alone is stored, thumbnailed and its
  text layer indexed on the server. A guardian turns it on for the profile
  under **Settings > AI** while inside it; that switch is the profile's own,
  and turning it on records the profile's consent to having its documents
  read, with the guardian named in the activity log. Asking about a document
  opens a chat on that document alone, the same conversation the owner has
  through the Coach. This hangs on the managed profile, not
  on the level: an adult who shares their record at manage still keeps the
  vault to themselves.

  **The guardian chooses where a managed profile's AI runs.** A profile has
  no keys of its own, so under **Settings > AI** inside the profile a
  guardian picks its provider source:

  | Choice              | What serves the profile                                                                                                   |
  | ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
  | The server's AI key | The operator's instance-wide key under **Admin > Coach**, and nothing else. The default, and the only option before 1.49. |
  | No AI provider      | Nothing. Every AI feature of the profile reports that no provider is set up.                                              |
  | Your default chain  | The default chain the guardian set up on their own account, with the guardian's own keys, sign-ins and local model.       |
  | Your chain "name"   | One named chain of the guardian's, exactly its entries in its order.                                                      |

  A guardian's chain serves the profile exactly as listed: no server key is
  appended behind it and nothing else is tried, so a chain whose provider is
  down refuses rather than falling back to a provider nobody picked. What the
  profile sends counts against the guardian's provider accounts. The
  guardian who picks a chain is the one who lends it; another guardian sees
  "a chain of another guardian" and can pick again, which replaces it. If
  the lending guardian stops managing the profile, or deletes the named
  chain, the profile has no AI until somebody picks again. It never falls
  back to the server key.

  A managed profile uses the AI provider chain its guardian chose, and that
  choice counts as the guardian's consent for the profile: a chain of the
  guardian's own keys and sign-ins serves the profile's Coach, briefing and
  summaries with no separate consent for the profile, the same way it serves
  the guardian. The server key still needs the profile's consent before
  anything leaves the server, and so does reading documents (above). The
  profile's own AI switches and usage level still decide every call. To
  switch AI off for the profile, the guardian picks **No AI provider**. The
  activity log names the guardian who changed the source, which source they
  chose, and whether it was a named chain or the default chain (never the
  chain's name). An adult who shares their record at manage level is not a managed
  profile: their AI stays theirs, and a delegate's AI work has no provider.

  Picking the server key on an install without one leaves the profile
  without AI, and the form says so. Setting a server key is an
  instance-wide decision, not a per-profile one: it also becomes the last
  fallback of every other account's default chain (see
  [AI providers](../integrations/ai-providers.md#byok-vs-admin-shared)), so
  weigh it as that rather than as a way to switch one profile on. Lending
  your own chain is the per-profile way.

- **Its reminders go to its guardians.** A record with no login has no
  channels of its own, so medication reminders, measurement reminders,
  safety-floor alerts, low-stock alerts and seizure-cluster alerts fan
  out to every active guardian, in that guardian's own language and over the channels that
  guardian already configured. Nothing else fans out; every other event
  stays on the path it was already on. The payloads carry no take or skip
  action, on any channel, so a notification about somebody else's record
  cannot be acted on from a lock screen. One guardian suppressing
  server-side reminders on their own device does not suppress anybody
  else's.
- Delivery attempts record both the record the message is about and the
  person it was sent to, so the admin notification diagnostic can answer
  "who was this for" and "whose record was it about" separately.

### Handing a record over to its person

Since v1.42 a guardian can hand a managed profile over to the person it
describes, so the record becomes their own account with its whole history.
Nothing is copied or moved; the profile's row gets credentials, loses the
managed marker, and stops fanning reminders out to its guardians.

- A guardian with a fresh second factor creates a one-time link (valid for
  one, seven or fourteen days, shown once) and proposes, for each guardian,
  no access, view only or manage. Only a keyed hash of the link is stored,
  at most one link per profile is open, and any guardian can withdraw it
  without a second factor.
- The person opens the link, sees the record's name, the expiry and who
  keeps which access, and chooses how they sign in. The claim runs as one
  transaction: the link is consumed, the proposals are applied, open
  invitations the record offered are withdrawn, and the disclaimer,
  onboarding and AI consent are reset so the person gives them themselves.
  After the first sign-in they confirm or change each guardian's access.
- **What a guardian set up does not come along.** Everything that opens the
  record, sends something out of it or holds a guardian's key to an archive
  or folder ends in the same transaction, whoever made it and whichever
  access the guardian keeps. The person sets up again what they want.

  | On the profile                                                                                                                  | At the claim |
  | ------------------------------------------------------------------------------------------------------------------------------- | ------------ |
  | Clinician share links, calendar feeds, the emergency card's link and its Wallet pass                                            | End          |
  | Notification channels (Telegram, ntfy, webhook, e-mail)                                                                         | Removed      |
  | The AI setup: provider, address, keys, chains, automatic document reading                                                       | Removed      |
  | Document sources: Paperless-ngx, Papra, a Google Drive or server folder, and the folder a Health Connect export is fetched from | Disconnected |
  | The scheduled doctor report                                                                                                     | Switched off |
  | Device and data connections: Withings, WHOOP, Google Health, Oura, Polar, Strava, Garmin, Nightscout, Dawarich                  | Stay         |
  | Everything recorded, imported or filed so far, and settings such as units, targets and modules                                  | Stay         |

  Device and data connections stay because they only bring readings in: a
  former guardian sees nothing of the record through them, and stopping them
  would silently end a sync the person relies on. They are listed under
  **Settings > Integrations**; the person should look there once and
  disconnect any that runs on somebody else's account or server. A connection
  that uses a provider app a guardian lent asks for a reconnect once that
  guardian no longer manages the record.

  Restoring a copy of the record from before the claim does not undo this. No
  copy carries links, channels or keys, and the restore leaves out the AI
  setup, the report schedule, the document folders, the AI consent and the
  disclaimer and setup a guardian confirmed, and names the settings in its
  report. A copy says whether the record was a managed profile when it was
  written, so this also holds after everything was deleted in between, and in
  another account.

  Copies written before v1.50.3 do not say it and are recognised by the date
  of the claim. That date is missing once an admin has deleted all data on
  the server, when the person deleted all their data before the update, and
  in any other account. In those cases an older copy brings a guardian's
  settings back, so after such a restore look through the AI settings and
  consent, the scheduled report, automatic document reading and the document
  folders.

  That the account began as a managed profile, and when it was claimed, stays
  with the account when its person deletes all their data, like the day it was
  created. Who took part and what access they were given does not.

- How the person signs in depends on the instance:

  | Instance                          | Ways in                    |
  | --------------------------------- | -------------------------- |
  | No SSO configured                 | Password                   |
  | SSO configured, `OIDC_ONLY` unset | Password or single sign-on |
  | `OIDC_ONLY="true"`                | Single sign-on only        |

  The guardian's panel and the claim page both show which ways are open.

- **Through single sign-on** (v1.43) the person picks a username and
  continues to the identity provider. When they come back, the provider's
  `(issuer, sub)` pair is bound to the record in the same transaction, the
  address is taken from the provider only when it asserts
  `email_verified: true` (otherwise the account has no address), and no
  password is set. Refused, with the record left exactly as it was:
  a provider identity that already signs in to an account on this instance
  (one identity, one account; the refusal is audited on that account as
  `auth.oidc.claim_conflict`), a verified address another account holds,
  a username taken in the meantime, a link that was used, withdrawn,
  replaced or expired while the person was at the provider, and a browser
  that is signed in to another account.
- The link never appears in a URL the server builds: the claim page sends it
  in request bodies only, and the single-sign-on leg carries a sealed,
  ten-minute, HttpOnly cookie that names the link by its id. The `/claim/`
  path and `hlp_` tokens are scrubbed from logs.
- The iOS app does not claim. The person claims in a browser and then signs
  in to the app as usual (with SSO, through the app's own SSO sign-in).

Audit rows: `managed_profile.handover.created` and `.revoked` on the record,
`managed_profile.claim_sso.started` when a single-sign-on claim starts,
`managed_profile.claimed` and `auth.claim` (with `method: "password"` or
`"sso"`) when it lands, and `managed_profile.handed_over` on each guardian's
own account. What ended with the claim is on the record too:
`share-link.revoke.handover`, `cycle.feed.revoke.handover`,
`care.feed.revoke.handover` and `emergency-card.link.revoke.handover` with
their number, and `managed_profile.handover.connections_ended` with the names
of the channels, connections and settings that were removed, never a value. A
guardian who leaves without a handover writes `share-link.revoke.guardian_left`.

## Seeing what happened

**Settings > Shared access** answers three questions for the owner, at
any time: who can open this record, since when, and when they last did.
Below that, a list of the days somebody else opened it and how many times
— one line per person per day, rather than a line per request.

That list is bounded by the instance's audit retention, and the page says
so with the actual number rather than a hardcoded one. The default is 365
days (`AUDIT_LOG_RETENTION_DAYS`); an operator who shortens it shortens
this view too, and the sentence under the heading changes to match. The
query is bounded to that window, so the sentence is the real limit of the
list rather than a caption over an unbounded one.

Two things the list does not claim, both worth reading before treating it
as an answer:

- **An empty list is not proof that nobody opened the record.** It means
  nobody did so within the window, and that any earlier row has been
  purged.
- **The list is capped.** It returns at most the hundred most recent rows
  inside the window; when it hits that ceiling it says so under the
  heading. A busy household can reach the cap in far less time than the
  retention window, and the oldest line on screen is then the oldest line
  shown, not the oldest that exists.

## What this does not change about the instance

Stated plainly, because a sharing feature is exactly the moment somebody
re-reads the trust model:

- **The operator could always read the database.** Anyone with server or
  database access, and anyone with an admin account on this instance, can
  reach health data directly. That was true before sharing existed and is
  unchanged by it. On a household instance the operator is usually one of
  the people using it; on an instance hosting other people, it is worth
  saying out loud.
- **Encryption at rest is instance-keyed, not per-user.** The encrypted
  columns are protected by the key in `ENCRYPTION_KEYS`, which belongs to
  the instance. Sharing does not weaken that, and it never did protect one
  account's data from the operator of the same instance.
- **AI processing stays under the record owner's consent**, because the AI
  surfaces are not part of what sharing covers.

## For operators

Nothing to configure. Sharing is available on every instance, needs no
environment variable, and does nothing until one account invites another.
The same is true of managed profiles.

Four operational notes:

- **Invitations disclose whether a username exists.** An invitation to a
  name nobody uses is refused with "no account with that name". That is
  deliberate: the alternative is a silent pending row that will never be
  accepted because the owner mistyped. The caller is already
  authenticated and the endpoint allows ten invitations an hour per
  account, which bounds how fast the surface could be walked.
- **Deleting an account** removes the grants it is party to. The audit
  rows naming that account as the one who opened somebody's record stay,
  and render as "a deleted account" — nulling them would turn "your
  daughter opened your record" into "you opened your record", which is
  worse than an unresolvable id. Deleting the last guardian's account is
  refused while the managed profile would survive it, so an account
  deletion cannot strand a record.
- **A managed profile is a user row and appears as one.** It is listed in
  the admin user list like any other account, with no e-mail address
  beside it and an internal username nobody is ever asked to type. No
  login path will accept it: there is no password hash to verify against
  and no address to look it up by.
- **The second-factor requirement is not the same on both features, and
  the difference is deliberate.** Creating a managed profile, deleting
  one, handing it over and inviting a second guardian require a second
  factor unconditionally, and a passkey counts as one there: an account
  with neither is refused and told to set one up, because those acts
  create or end a permanent relationship over somebody who cannot object.
  Offering manage access on an ordinary invitation asks for a fresh factor
  only from an account with TOTP or a security key, so
  an instance where nobody has enrolled a factor can still use every level
  of ordinary sharing. All of them are browser-only either way.
