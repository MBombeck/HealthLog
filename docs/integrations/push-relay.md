# Push relay

Apple delivers a push to the HealthLog app from the App Store only when it is
signed with the key of the Apple developer account that publishes the app. A
self-hosted server does not have that key, so on its own it cannot reach the
App Store app: no confirmation that a dose was recorded on another device, no
silent sync, no ending the Live Activity from the server.

The push relay closes that gap. It is a small service run by the HealthLog
project at `push.healthlog.dev`. Your server seals each notification for the
device it is meant for, hands the sealed envelope to the relay, and the relay
passes it to Apple inside a fixed template. The relay holds the APNs key; it
never holds a key that opens an envelope.

The relay's source, protocol and test vectors are public in the
`healthlog-push` repository (Apache-2.0; the specification and vectors CC0).

## What the relay sees, and what it does not

The relay sees delivery metadata (the device's push token while it forwards,
kept at rest only as a keyed hash; your server's instance id; the class,
lifetime, size and time of each push; the version of the person's consent),
never what a notification says; the full list, and how long each item is kept,
is the relay's privacy notice at `https://push.healthlog.dev/privacy`, which
is the authoritative text. With the separate Live Activity consent (see "Live
Activity start and update" below), the content state of a Live Activity start
or update passes the relay and Apple in the clear.

Every alert and every silent push carries an envelope sealed with HPKE
(RFC 9180, auth mode, X25519, HKDF-SHA256, ChaCha20-Poly1305) for that one
device. The envelope has
a fixed size per class and its header names no key, so envelopes do not tell
devices or servers apart either.

Within a class the relay cannot tell one kind of push from another. Over the
relay every alert lives 15 minutes and every silent push an hour, whatever it
is, and the retry schedule is one per class too. What stays readable beside
the envelope, because the relay needs it to hand the push to Apple:

- the class (alert, silent, Live Activity), which also sets the APNs
  priority: 10 for an alert, 5 for a silent push;
- the remaining lifetime (`ttlSeconds`, rounded down to the minute), which
  falls with each retry and names nothing finer than the class;
- the size, which is fixed per class, and the time;
- an opaque collapse id per device, the same for pushes that replace each
  other (a reminder and its follow-ups for one dose, a device's intake
  syncs), so the relay can see that two pushes belong together, never what
  they are about;
- for a Live Activity push, its event (start, update or end).

What timing can reveal is said plainly: whenever a dose changes (recorded,
skipped, undone, deleted or purged with the history), your other devices get
an alert, a silent sync or both, so the relay and Apple can see that
something happened at that moment; a medication reminder that goes over the
relay shows them when a dose is due. Apple can link the timing to your Apple
account. That is why a device that plans its own reminders
keeps them off the relay, and why turning the relay on is each person's own
choice.

The holder of the relay's APNs key (the relay operator, or anybody who steals
that key) can make a notification appear in the app's name. They cannot read
your data, and the app acts only on notifications whose envelope opened with
a sender key it pinned from your server.

What runs and how it performs can be checked from outside:
`https://push.healthlog.dev/version` reports the release, its image digest and
the hash of the running binary, which `scripts/verify-release.sh` in the
`healthlog-push` repository compares with the signed release;
`https://push.healthlog.dev/stats` publishes day totals for the last 7 and 30
days (how many pushes went to Apple, the shares accepted, failed or
throttled, and Apple's answer time), only while at least three servers use
the relay; and the repository's transparency report lists authority requests,
key rotations and every relay release.

## Turning it on

The relay is off until an admin turns it on, and the server asks once.

1. After the update an admin is asked, once for the whole server: **Use the
   HealthLog push relay?** The question sits where an
   admin lands: on the dashboard after signing in, on the admin start page,
   and in the server setup's notifications step. It goes away only by an
   answer. **No** keeps the relay off, and nobody on this server is asked
   again. **Yes** opens the dialog of step 2.
2. The dialog asks for three confirmations, each with its own checkbox and
   each linking its document: that you accept the relay terms, that you have
   read its privacy notice, and that you run this server privately for
   yourself or your household. The hosted relay is for private and household
   use only and is not a medical service. A relay that takes new servers by
   invitation only also needs its code (below). The same dialog opens from
   the switch **Offer to this server's users** on the **HealthLog push relay**
   card in **Admin > Push and channels**, which is also where you change your
   answer later; the card lists what the relay sees and what it does not
   under **The relay sees**, with links to the full privacy notice and
   the terms.
3. Your server creates its instance key, stores it encrypted, and registers
   with the relay. The answer counts as yes only once that registration
   succeeded: a refused one (a missing or used invite code, a relay that
   is not taking new servers) leaves the question open with the reason, and
   you can answer yes again. The card then shows the relay's state as a pill
   (Connected, Disrupted, Not reachable, Off, Own APNs key or Unavailable)
   and how many devices are bound; what this server handed the relay lately,
   the hand-off time and the relay's last status check sit under **Delivery
   details**.
4. Each person sees a card in the iOS app once and decides for themselves.
   This needs the iOS app 1.7 or later; an older build keeps its local
   reminders.
   Only "Turn on" creates the keys on the iPhone and binds it. The choice
   stays in the app's notification settings and can be withdrawn there at any
   time, even while your server is unreachable.

When the relay's text changes in an update, as it did in 1.49.0 when
medication reminders began to go over the relay, the card asks every admin to
read the new text and confirm it once (**Review and confirm**). The relay keeps
running until then, and confirming changes nothing at the relay. The version
of the consent text people see in the app (`push.relay.consentTextVersion` on
`/api/auth/me`) moves with it, so the app can show its card again; the server
never unbinds a device over an older version.

The question is not asked where it would change nothing: with
`PUSH_RELAY_MODE=off`, without pinned relay keys, or on a server with an APNs
key of its own, which never sends over the relay. The answer is published to
the apps as `push.relay.operatorDecision` on `/api/auth/me` (`undecided`,
`on`, `off`), with `push.relay.canDecide` for an admin of a server whose relay
is available; the app asks each person only while it is `on`. The answer is
given on the web admin page: the routes behind it are admin routes and take a
signed-in browser session only, never an app token. A backup carries the
answer; restored onto a new host, a no stays no, and a yes asks again,
because the registration belongs to the old host and does not travel.

Turning the switch off deletes your instance at the relay, which removes every
device binding with it, and deletes the instance key here. If the relay is not
reachable at that moment, the server keeps the key, sends nothing, and retries
the deletion until the relay confirms it. Revoking a device or withdrawing
consent reaches the relay the same way. The apps notice it
on their next sync and go back to local reminders on their own.

### Invite codes

The hosted relay accepts every server whose admin says yes, without a code.
A relay can also accept new servers by invitation only: a relay you run
yourself may want that, and the hosted relay would switch to it only to stop
abuse, with servers already registered staying in. In that mode a server that
registers for the first time needs a one-time invite code. Ask for one at
`relay@healthlog.dev`; if you run your own relay, `healthlog-push admin invite`
prints one. A code has 24
characters (letters, digits, `-` and `_`), is valid for 7 days and registers
exactly one server.

Enter the code in the dialog when you switch the relay on: **I have an invite
code** opens the field, and after an invite refusal it is open already. Without a code the field stays empty and nothing changes for a relay
that accepts everyone. The code is sent with that one registration and is
never stored or logged on your server; the relay spends it only when the
registration succeeds.

If the relay refuses, the card says why within the same click:

- **This relay is invite-only.** No code was entered. Use **Enter invite
  code** on the card and try again.
- **The relay refused this invite code.** The code is unknown, expired or
  already used. Ask for a new one.
- **The relay is not taking new servers right now.** Registration is paused at
  the relay. Your server asks again on its own once the relay's pause is over.

After an invite refusal your server does not keep asking the relay; it waits
until you enter a code. A server that is already registered never needs a
code again, also not after an update or a relay restore.

### Checking it works, and the instance key

The relay card has **Send test push**: one harmless sealed notification to
each of your own devices that use the relay. The card shows what the relay
answered, verified against its pinned signing key, and whether the push was
accepted for delivery. Once you open the notification, the app reports it
the next time it syncs, and the card adds when the push was opened on that
device. Use it after turning the relay on, after an update, or when someone
says notifications stopped.

Your server signs every relay request with its own instance key. It replaces
that key every 30 days through the relay's rotation endpoint, and **Rotate
relay key** does it at once (the relay allows one rotation a day). The new
key is kept before the request leaves, so a lost answer cannot lock the
server out, and the old one is kept for 7 days.

### Sender keys

Envelopes are sealed with this server's sender key, which every device pins.
A new sender key is announced to the apps as `next` at least 7 days before
it seals anything, then becomes `current`; the old one stays pinned as
`previous` for 30 days and is then deleted. The regular rotation is yearly.
If a sender key is ever exposed, `POST /api/admin/push-relay/rotate-sender-key`
(an admin with a fresh proof: the second factor if one is enrolled, otherwise
the password; audit-logged) replaces it at once;
devices that have not fetched the new key show a neutral notification until
the app is opened.

### Deleting an account

When an account is erased (by the person, by an admin, or by the purge after
the grace window), the server tells the relay to drop the binding of each of
its devices. The unbind is queued with the erasure and sent by the relay's
background pass, so a relay that is down delays it without blocking the
deletion; it is retried for 7 days. The app's own "turn off" also revokes its
binding directly at the relay.

Only the relay's signed answer confirms an unbind. While your server cannot
reach the relay it registered with (`PUSH_RELAY_MODE=off`, or a
`PUSH_RELAY_URL` changed after the relay was turned on), the unbinds wait and
the relay card says how many, and that the server is still registered there.
That relay keeps the server's device bindings until the server leaves it:
set the variable back and switch the relay off. An unbind is dropped unsent
only once this server has no instance at a relay any more. Its bindings went
with the instance then, with one exception: the relay refused the deletion
until the server gave up, or no longer accepted the server's key (next
section). The bindings stay at the relay in that case, those of an erased
account included, until its own retention removes them: the next section says
when.

### Turning the relay off

Turning the relay off on the card counts at once: your devices are released,
nothing more is sent, and no answer of the relay turns it on again. The
server then deletes its instance at the relay, with every binding, and asks
again each minute while the relay is out of reach. A relay that refuses the
deletion, because it suspended this server or wants a newer HealthLog, is
asked until seven days after you turned it off. Then the server deletes its
own key and registration, and the bindings stay at the relay until its
retention removes them:

- If the relay suspended the server, 365 days after the suspension. That the
  relay no longer hears from the server does not shorten this.
- Otherwise 13 weeks after the week of the last contact.

If the card says the relay does not accept this server's signature, turn the
relay off and on again. The server registers anew with a fresh key, and the
app binds each device again. This can happen after a database was restored
from a dump older than the last rotation of the instance key, which the
server changes every 30 days.

### What goes over the relay

- the medication reminder, to the devices that get their reminders from this
  server (see below);
- the confirmation that a dose was recorded on another device, and the
  notice that a dose answered there is open again (`reopened`: undone,
  edited back to open, moved, or deleted, one by one, in bulk or with a purge
  of the history), for doses of the last 36 hours;
- the silent sync that tells another device to refresh. It goes out on every
  dose change, also beside the confirmation, so a confirmation that does not
  arrive never leaves a device with the old state. A device also gets one
  right after it binds, over the relay even on a server with its own APNs
  key: the relay keeps a new binding, and starts a Live Activity for it, only
  once Apple has accepted a push for it, and a phone that plans its own
  reminders may otherwise get none for weeks. While no push for the binding
  was accepted, the Live Activity pass sends that sync again, at most every
  half hour, instead of a start the relay would refuse;
- the end of a medication Live Activity, sent with a statement the device
  signed when the Activity started (the relay never learns when an Activity
  starts);
- other server notifications such as low stock or a seizure cluster;
- security alerts: a sign-in from a new device, a passkey added or removed,
  an access token revoked, a device signed out because its sign-in token was
  used twice. They break through a Focus (time-sensitive);
- a silent wake when a server-side sync stored new readings (Withings,
  Garmin, Oura, WHOOP, Polar, Strava, Google Health, Nightscout, or a food
  tracker posting with a token), so the app, its widgets and the Watch are
  current without opening the app. It names only the kind of data that
  changed (measurements, sleep, workouts, nutrition), never a value;
- a silent wake asking the app to run its Apple Health upload when the
  server has received nothing from it for six hours while the app is still
  in use;
- the visible notice that Apple Health has sent nothing for a day, once per
  quiet spell and only in the daytime, for a phone whose app was swiped away
  and therefore takes no silent wake (`docs/using/sync-stalled-notification.md`).

### Apple Wallet passes

The relay also carries the emergency card's Apple Wallet pass (from v1.50,
`docs/using/emergency-card.md`), in two ways that are not pushes of the app:

- **Signing.** The server sends the pass's `manifest.json` (file names and the
  SHA-1 of each file) and gets a signature by the project's Pass Type ID back.
  The relay never sees the pass's text, its link or its serial number; each
  text table carries a random line per build, so a hash cannot confirm a guess
  at the content. It keeps the SHA-256 of each signed manifest with the
  instance id and the day for 400 days, readable only by the relay operator,
  to trace a pass reported as misuse.
- **Update pushes.** When a pass changes or is withdrawn, the server asks the
  relay to send an empty push to the devices that hold it. Wallet registers
  with your server directly, not with the relay; the relay sees each pass push
  token only while it forwards, and the time. The timing can show that
  something on a card changed (a medication or an allergy, say), never what.
  Content changes are held to one push per pass every 15 minutes and 24 a
  day; a withdrawal goes at once.

A server that signs with its own Pass Type ID (`WALLET_APPLE_*`,
`docs/self-hosting/apple-wallet.md`) uses neither: it signs and pushes to
Apple itself.

### Live Activity start and update

Starting a medication Live Activity from the server, and updating it as the
dose turns due, overdue or is snoozed, is a separate choice. The content a
Live Activity shows cannot be sealed, so the relay and Apple can see when a
dose is due. The app asks for it with a second switch of its own, off by
default, beside the relay switch; the device signs that consent with its
binding key, and turning the relay off turns it off too. The content carries
only the state and the timing (pending, due, overdue, snoozed, the countdown
and the time format), never a medication name; the relay refuses anything
else. Each dose starts at most one Activity, and the relay limits starts and
updates per device and day.

The server starts an Activity only for a medication whose own Live Activity
switch is on, and only for a dose entering its window: from two hours before
the scheduled time until the dose turns overdue. A dose already overdue,
missed, taken or skipped never gets a start, also not on the first run after
the consent, so nothing that is already behind turns up on the lock screen.
When several doses qualify, the earliest one starts first. Each start carries
a random id of its own, which the relay writes into the Activity and the app
reports back, so the server knows which dose each Activity shows: two doses
due close together get one Activity each, up to four on a phone, and ending
one leaves the others running. An app version that does not report the id
keeps one server-started Activity at a time, and a dose whose Activity was
ended for an earlier one starts again once that one is done. The id tells
the relay and Apple nothing about the dose. Turning a medication's switch
off, pausing or ending the medication ends an Activity the server started
for it. Withdrawing the Live Activity consent or the relay consent ends every
Activity the server started on that device, before the relay forgets the
consent or the binding; a missed dose's Activity still ends after that.

The relay keeps the Live Activity consent with the device's binding. When the
binding is made anew, for instance after the relay removed one it could not
confirm within two days, or with a new key, the consent is gone with it, and
the app signs it again; a re-bind the relay still knows keeps it. Until the
app has signed again the server sends no start or update, and the admin
notification diagnostic names the reason.

On the server it is held back by `PUSH_RELAY_LIVE_ACTIVITY` until the app's
device test has passed; while that is off only the end of a Live Activity goes
over the relay, and the next pass ends every Activity the server started. A
server with its own APNs key is not affected, except that an Activity the
relay started also ends over the relay there.

### How often

The silent wakes are rationed, because Apple stops waking an app that gets
too many of them:

- the data wake goes out at most once every five minutes and three times an
  hour per account; changes in between are merged into the next one, never
  dropped. A sync you started from a device does not wake that device, it
  already has the result;
- the Apple Health wake goes to a device at most three times a day, at least
  four hours apart, and only while the app was opened in the last three days;
  after two weeks without any upload the server stops asking;
- no device gets more than four of these wakes an hour together, and over the
  relay none beyond the relay's own six silent pushes per device and hour.

The relay keeps its own count of those six (it halves its limits for a while
after a restart). When it refuses a silent push for that budget anyway, the
push counts as not delivered: the intake sync is owed and the data wake keeps
its changes, and no silent push goes to that device before the time the relay
named. The next minute after that, the server sends one fresh intake sync for
however many changes arrived meanwhile, then the wake. An alert the relay
refuses for a budget waits for the relay's time and is sent again within its
15 minutes.

Both wakes go only to app versions that registered a push key; older app
versions get nothing new. A server with its own APNs key sends the same
sealed wakes itself.

The mood reminder does not go over the relay; the app plans it itself.
Check-up, appointment and cycle reminders do, because the app plans none of
them. A medication reminder goes over the relay to exactly the devices
the server would remind over its own APNs key: a device set to server
delivery, a device without its own setting on an account set to server
delivery, and a device that reminds itself but whose local plan has run out
(past the runway it reported, or 3 days without a request). A device that
reminds itself keeps the reminder, and the follow-ups for a dose still open,
on the iPhone.

Nothing about another person's record (guardian features) goes over the
relay: no reminder or other alert about a managed profile, and not the silent
intake sync a guardian's device gets when a managed profile's dose changes.
Over the server's own APNs key that sync still reaches the guardian's
devices; over the relay the app refreshes a managed profile when it opens.

### Diagnostics on the device

The app's push diagnostics screen reads `GET /api/devices/me/push-diagnostics`
for the device it runs on (named by its `X-Device-Id`). It shows how pushes
reach that device (the relay, the server's own APNs key, or not at all),
whether they are sealed, the relay's state and the device's binding, whether
the server or the app reminds the device of a dose (and until when the app
does), and the
silent budget: how many of the six silent pushes an hour the device has used,
how many of the four wakes, whether an intake sync is owed and when the next
one fits (by the server's count, or the later time the relay named when it
refused one). It also lists the newest push of each kind (alert, silent sync,
wake, Live Activity) with its outcome, the last receipt the app sent back, and
the APNs token, masked to its first and last eight characters.

It never shows another device, a token in full, or what a notification said.
Over the server's own APNs key the alert row appears only while the device is
the account's one APNs device, because the server records those attempts per
account, not per device. Operators who need the whole account see the same
values, computed by the same code, in the admin notification diagnostic.

### When the relay is down

A device that plans its own reminders keeps them. A device that gets its
reminders from this server gets none whose deadline passes during the outage.
Your server keeps each push with its deadline (an alert 15 minutes, a silent
push 1 hour, a Live Activity end 4 hours, a Live Activity start or update 15
minutes) and retries with backoff; a push past its deadline is dropped, never
delivered late. A push that waited is dropped as well when the device got a
new push token or key meanwhile, because it was sealed for the old ones and
the app could only show a placeholder. After three failed connections in a row
the server stops trying item by item and checks the relay's status instead:
after one or two minutes, and once the outage is older than a quarter of an
hour after three to six. Which it is, is drawn anew each time, so the servers
do not all come back in the same minute.

Apart from pushes, the server asks the relay once an hour how its instance
stands (a signed `GET /v1/status`: the relay's state, a notice, the device
count it holds). The relay sees that this server is there and when it asked,
nothing about a person or a device.

Security alerts follow the same rule: over the relay one lives 15 minutes,
like every alert, so a phone that is offline or out of reach for longer than
that (a flight, a night in flight mode, a relay outage) does not get it
later. The relay is not their only way. A security alert goes to every
channel the person has set up, not only to the first one that took it: an
e-mail address (when the server has SMTP), Telegram, ntfy, a webhook, Web
Push in a browser. **Settings > Security** lists the account's recent
security activity and its sessions either way. Anyone who relies on these
alerts should set up one channel besides the app.

A relay outage never counts against a device or switches a notification
channel off. Only Apple's "unregistered" answer for a device token deletes
that device, and if more than a third of the relay devices get that answer
within an hour, the server holds further deletions for a day, because that
pattern points at a fault, not at a wave of uninstalls.

While the relay is down, or when pushes it accepted never arrived on a
device, the app shows that syncing with your other devices is disrupted, so
nobody relies on a confirmation that did not come.

## Privacy notice in short

The relay operator is the maintainer of the HealthLog project, acting as an
independent controller for the relay's metadata. Delivery rests on each
person's consent, given on the app's card and withdrawable there at any
time; without it nothing goes over the relay and everything else works as
before. In the app, "My data at the relay" shows what the relay holds about
the device, and turning the relay off erases it. What is kept and for how
long is in the relay's privacy notice, `https://push.healthlog.dev/privacy`,
and its terms are at `https://push.healthlog.dev/terms`.

## Configuration

All optional, all on the compose whitelist.

| Variable                   | Default                      | Meaning                                                                                                                                                                        |
| -------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUSH_RELAY_MODE`          | `allowed`                    | `off` hides the relay and its admin question; a server still registered with a relay keeps the card, saying so, until it has left that relay                                   |
| `PUSH_RELAY_URL`           | `https://push.healthlog.dev` | the relay origin; `https` only                                                                                                                                                 |
| `PUSH_RELAY_KEYS`          | the hosted relay's keys      | the relay's identity public keys, Ed25519, unpadded base64url, comma separated                                                                                                 |
| `PUSH_RELAY_LIVE_ACTIVITY` | off                          | `on` lets Live Activity start and update go over the relay to devices whose owner gave the separate Live Activity consent; leave it off until the app's device test has passed |

Every relay answer must carry a signature by one of the pinned identity keys,
bound to the method, path and nonce of the request it answers, and fit the
expected shape and size (at most 256 KiB). Retry hints are taken only from the
signed body, never from the unsigned `Retry-After` header, and capped at a
day. An answer without one is treated as if it
never arrived; it is never read as a refusal, a revocation or a deletion. A
relay without pinned keys cannot be used at all.

A server with its own APNs key (`APNS_*`) does not need the relay. It seals
the same envelopes and sends them to Apple itself, so the app sees one format
on every path.

## Running your own relay

A relay you run yourself cannot serve the App Store app: Apple accepts pushes
to that app only with the HealthLog project's key. Your own relay works with
an app you build from source and sign with your own Apple developer account.

- One server and your own app build: use your own APNs key (`APNS_*`); no
  relay needed.
- Several servers, or an organisation, with your own app build: run your own
  relay from the `healthlog-push` repository, set `PUSH_RELAY_URL` and
  `PUSH_RELAY_KEYS` on each server, and point your app build at it.

Organisations (a practice, a care service, an association) do not use the
hosted relay under its terms; they use their own APNs key, their own relay, or
contact `relay@healthlog.dev`.
