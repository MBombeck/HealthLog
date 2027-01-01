# openScale, live

[openScale](https://github.com/oliexdev/openScale) reads Bluetooth scales on
Android without the vendor's cloud. Its companion app
[openScale-sync](https://github.com/oliexdev/openScale-sync) can post every
weigh-in to an address of your choice, and HealthLog takes it there. For the
history on a file, see the
[openScale export](./data-import.md#openscale-export); both can be used for the
same weigh-ins.

You need openScale 3.1.3 or later and openScale-sync 0.6.4 or later. The phone
has to reach your HealthLog address, at home or from outside.

## Setup

1. In HealthLog, open **Settings > API & tokens**, choose **New token**, give
   it a name such as "Scale" and the access **Readings**. Copy the token; it
   is shown once.
2. In openScale-sync, open the **Webhook** service and switch it on.
3. **Webhook URL:** `https://healthlog.example.com/api/ingest/openscale?user=1`
   with your own server in front. Enter the final `https` address: on a
   redirect the phone can lose the token.
4. **Authorization header (optional):** the word `Bearer`, a space, then the token.
5. Tap **Test connection**. Then tap **Sync with Webhook** once, which sends
   the history openScale has. On a slow server this first full sync can show an
   error, because the app waits only 30 seconds; the next one finishes it, and
   nothing is stored twice.

`user` is the number of your openScale user. If you do not know it, leave `1`
in: until the first weigh-in is stored, a number that fits nobody is answered
with the ones the phone sent, for example `This phone sent: 2 (Anna)`.
openScale-sync shows that answer on the service's page.

## Several people on one scale

openScale-sync sends every openScale user of the phone to the one address, and
has no switch to pick one. HealthLog takes only the user the address names and
leaves the others out.

A token belongs to one HealthLog account and, from its first weigh-in, to one
openScale user. Another number with the same token is refused, so a typing
mistake never puts one person's weight into another's record. After setting up
openScale anew on a phone, check the number: it can change. A new number needs
a new token.

The app holds one address, so one phone feeds one HealthLog account. The other
people use openScale-sync on their own phone, or the CSV import.

## What comes over

The same as from the CSV export: weight, BMI, body fat, body water, muscle,
bone and lean mass, visceral fat, waist, waist-to-height ratio and heart rate.
Water and muscle, a percentage in openScale, become kilograms of that
weigh-in's weight.

Not taken: BMR, TDEE and caliper fat, which openScale calculates; hips, chest
and other lengths, impedance, comments and your own measurement types, which
have no metric in HealthLog.

A value outside the plausible range of its metric is left out; the rest of the
weigh-in is stored.

## Corrections and deletions

| What happens                                 | In HealthLog                                                                                                           |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| You change a weigh-in in openScale           | The reading follows, unless you corrected it in HealthLog                                                              |
| You delete a weigh-in in openScale           | It goes here too if HealthLog hears of it while the weigh-in is less than 24 hours old; delete older ones in HealthLog |
| You correct or delete a reading in HealthLog | It stays that way at that time, whatever openScale sends later                                                         |
| openScale-sync sends everything again        | Nothing changes, nothing is stored twice                                                                               |
| You clear a user in openScale                | Your readings stay; at most those of the last 24 hours can go                                                          |
| The weigh-in is here from the CSV import     | It stays as imported; later changes in openScale do not reach it                                                       |

A changed time arrives as a deletion and a new weigh-in. Where HealthLog keeps
the old one, because it is older than 24 hours, came from the CSV import, or
you corrected or deleted it here, the new time appears as a second weigh-in.
Delete the one you do not want in HealthLog.

If weigh-ins of the last day are missing here after reinstalling openScale, tap
**Sync with Webhook**.

## Webhook or Health Connect

openScale-sync can also write into Health Connect, which
[HealthLog Sync](./health-connect.md) reads. Use one of the two. With both, the
same weigh-in counts once: whichever came first is kept. After you correct a
reading, though, the other way can bring the old value back as a second
reading, and Health Connect does not carry every metric.

## When something is refused

openScale-sync shows the answer, keeps the weigh-in and sends it again with the
next weigh-in or when you open the app. **Periodic background sync**, about
every six hours, is off until you switch it on. After three refusals in a row
the app stops until the next of these, and nothing is lost while you put it
right.

| Answer     | What to do                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `HTTP 401` | The token is wrong, revoked or expired (a year at most), or the address redirects. Enter the final address or create a new token. |
| `HTTP 403` | The token is of another kind. Create one with the access **Readings**.                                                            |
| `HTTP 409` | The token already belongs to another openScale user. Create a new one.                                                            |
| `HTTP 422` | The number after `user=` is missing or fits nobody. The answer names the ones sent.                                               |
| `HTTP 503` | HealthLog could not store everything right now, or is still storing the last full sync. The app sends it again.                   |

For the request itself see `POST /api/ingest/openscale` in the
[API contract](../api/openapi.yaml).
