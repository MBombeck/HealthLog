# Account copies and restore

HealthLog keeps copies of each account so that one account can be rolled back
on this server. These copies are per account. They cannot rebuild a lost
server: a restore writes into an account on this server, the one the copy
belongs to, or, when that account has been erased, one you choose (see
"Restoring an erased account"). To recover a server, you need a database dump
and the encryption keys. That procedure is in
[disaster-recovery.md](disaster-recovery.md).

## What exists

| Copy                    | Where                     | When                                                           | Kept                                                                          |
| ----------------------- | ------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Weekly account rollback | this database             | Sundays 03:00                                                  | one per account, replaced in place each week                                  |
| Manual copy             | this database             | **Backup now** in Admin > Backups                              | one per account, replaced by the next **Backup now**                          |
| Copy before a data wipe | this database             | right before "Delete all data" deletes anything                | until `ACCOUNT_DELETION_GRACE_DAYS` has passed, then the purge job deletes it |
| Copy before a restore   | this database             | right before a restore replaces anything                       | as long as the copy before a data wipe, 14 days when that is `0`              |
| Uploaded copy           | this database             | when an admin uploads a file in Admin > Backups                | until deleted                                                                 |
| Off-host copy           | your S3-compatible bucket | nightly at 03:10 Europe/Berlin, one object per account per day | as long as the bucket's lifecycle rule keeps it                               |
| Personal export         | the person's device       | Settings > Export, "Full backup"                               | wherever they keep it                                                         |

The first four and the off-host copy carry the whole record, document files
and ECG traces included, with the database's ciphertext inside them as
stored. An uploaded copy holds whatever its file held. The personal export is
portable: readable values, and documents as metadata only. It is meant for
the person to keep and read. A restore refuses it when the file lists any
document, because it carries no document content to put back. It does not hold:

- completed mental-health questionnaires (WHO-5, PHQ, GAD),
- the record of consents given,
- the files and the extracted text of documents, and what documents are linked
  to,
- entries that were deleted.

What a file does not hold, a restore leaves as it is in the account. That goes
for the kinds above, and for a copy from an older version, which has no word
for what came later. The result lists them under
"Not in the file, left unchanged" with their number. An empty part is not a
missing one: where the file says there was nothing, nothing is what comes back.

A personal export put back into the account it came from also leaves the
deletions standing, so the next sync of a phone does not bring deleted entries
back. Where the file holds an entry that was deleted after the download, the
file wins and the entry returns. Medications, doses and lab results the account
still holds keep their ids, so a dose waiting on a phone finds its medication.
A medication that was deleted in the meantime returns as a new one, and a dose
a phone still holds for the old one is refused. Into another account, or after
the record was wiped, everything in the file comes in new.
A file written before 1.51.0 does not hold the link between a medication, or a
dose, and Apple Health. When the account no longer has the medication either, the next iPhone sync adds it and
its doses a second time. The same goes for doses an older file took out of the
account when a newer file is restored right after it, without a sync in
between. The result names each medication with such doses. Delete the restored one after the sync, or restore one of this
server's own copies instead, which hold the link. A file from 1.51.0 on holds it
for the account it came from; another account does not take it over.

Two kinds of data are not in any account copy: workout GPS routes and sample
series (heart rate, pace, power over the session). A restore leaves the ones of
every workout that is in the copy where they are, so they are lost only with
their workout: when it was added after the copy was taken, and after
**Delete all data** or the erasure of the account, whose copy brings the
workouts back without them. The only backup that holds them is a dump of the
whole database ([disaster-recovery.md](disaster-recovery.md)); take one first
if they matter. Credentials, devices, share links and account grants are left
out on purpose (see "What a restore does not touch").

A copy from a newer version can hold a section this version does not know.
The restore goes through without it and names it in the result, so update the
server first when the copy comes from a newer one.

The JSON import in Settings > Export & import is not a restore. It adds
measurements and mood entries, up to 16 MB and 10,000 entries per list.

## The deletion grace window

`ACCOUNT_DELETION_GRACE_DAYS` (14 by default, at most 30) sets how long an
erasure waits:

- **Deleting an account**, or a guardian deleting a **managed profile**, locks
  the account at once. Every session, refresh token, API token, connector and
  share link is revoked, sign-in is refused with the date the account is
  erased, and nothing runs for the account any more: no reminders, syncs,
  copies, scores or AI work. The record, its stored copies and its off-host
  objects stay as they are. **Admin > Users** shows the account with its
  erasure date and an **Undo deletion** button. When the window ends, the
  hourly `account-deletion-purge` job erases the account and asks the bucket to
  delete its off-host objects.
- **Delete all data** first stores the whole record as a copy of its own
  (shown as "Before all data was deleted" in Admin > Backups), then empties the
  record. An admin can restore that copy until the window ends. The off-host
  objects from before the wipe are kept until then too.

Database dumps are not purged per account: a deleted account stays in them
until they age out (`DB_BACKUP_KEEP` nights on the server, and the bucket's
lifecycle rule for `database/`). The deletion dialogs say so.

`0` erases immediately, as releases before 1.46 did. The Data & Privacy page
and the deletion dialogs state the configured number.

## Restoring an account

In **Admin > Backups**, every stored copy has **Restore**. The dialog first
shows what the copy holds, then asks you to type `RESTORE`. The restore runs
in the background and replaces the account's data tables: every row the copy
holds comes back under its original id, and every row the account gained
after the copy was taken is deleted, in every kind of record the copy holds. The account's current state is stored
first, as a copy of its own (shown as "Before a restore"), so a restore of the
wrong copy can be undone the same way, except for the GPS routes and sample
series of workouts added since: no copy holds those. The dialog
says how many workouts with a route or series are newer than the copy. A file
that names its workouts by neither id nor source key costs older workouts
theirs as well; the result after the restore counts what was lost. What is entered or synced while the
restore runs is in that copy too. If the copy cannot be written, or the account
keeps changing under it, the restore stops and nothing is changed; try again
when nothing is syncing. **Backup now** beforehand is not needed; it copies
every account on the server and leaves the weekly copies alone.

_Also restore instance settings_ writes the registration, MFA, locale, module,
notification and AI settings from the copy back for the whole server. Leave it
clear unless those settings themselves need to go back.

### Getting back a deleted medication

Deleting a medication takes its schedule and every recorded dose with it, and
the server keeps no trash. The iPhone app up to 1.7.3 deleted a medication when
it was asked to archive it; from 1.50.3 on the server archives it instead. What
was deleted before comes back only from a copy made earlier. This lists what was
deleted, when, and under which id:

```bash
docker compose exec -T db psql -U healthlog -d healthlog -c \
  "SELECT created_at, user_id, details FROM audit_logs WHERE action = 'medication.delete' ORDER BY created_at"
```

Act soon: the weekly copy is overwritten on Sunday at 03:00, and nightly dumps
are kept for seven days unless you changed `DB_BACKUP_KEEP`.

| Copy                                                  | Brings it back                | What else changes                                                                    |
| ----------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------ |
| Database dump from before the deletion                | yes, on its own               | nothing, with the steps below                                                        |
| Weekly or off-host account copy (**Restore**)         | yes                           | the whole account goes back to the day of the copy; everything entered since is gone |
| The person's "Full backup" file, uploaded by an admin | yes, if it lists no documents | the same: the whole account goes back to that file                                   |
| JSON import in Settings > Export & import             | no                            | it only adds measurements and mood entries                                           |

To take one medication out of a dump, restore the dump into a second database
beside the live one and copy that medication's rows across. The commands are for
the bundled compose file. Take a fresh dump first, as with any change made by
hand:

```bash
docker compose exec -T db pg_dump -U healthlog -Fc healthlog > healthlog-current.dump
docker compose exec app ls /var/lib/healthlog/backups
docker compose exec db createdb -U healthlog healthlog_old
docker compose exec -T app cat /var/lib/healthlog/backups/healthlog-<time>-daily.dump |
  docker compose exec -T db pg_restore -U healthlog -d healthlog_old --no-owner --no-privileges
```

Then run this with the medication's id from the list above. It is one
transaction: it copies the medication and everything that belongs to it, or
changes nothing.

```bash
docker compose exec -T db psql -U healthlog -d healthlog -v ON_ERROR_STOP=1 -v med=<medication id> <<'SQL'
BEGIN;
CREATE EXTENSION postgres_fdw;
CREATE SERVER hl_old FOREIGN DATA WRAPPER postgres_fdw
  OPTIONS (host '/var/run/postgresql', dbname 'healthlog_old');
CREATE USER MAPPING FOR CURRENT_USER SERVER hl_old
  OPTIONS (user 'healthlog', password_required 'false');
CREATE SCHEMA hl_old;
IMPORT FOREIGN SCHEMA public FROM SERVER hl_old INTO hl_old;
SELECT set_config('hl.med', :'med', true);
DO $$
DECLARE t record; cols text; n bigint;
BEGIN
  FOR t IN
    SELECT 'medications' AS tab, 'id' AS col, 0 AS step
    UNION ALL
    SELECT c.relname, a.attname, 1
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
    WHERE k.confrelid = 'public.medications'::regclass AND k.confdeltype = 'c'
      AND c.relname NOT IN ('telegram_reminder_messages', 'medication_intake_import_jobs')
    ORDER BY step, tab
  LOOP
    SELECT string_agg(quote_ident(o.column_name), ', ') INTO cols
    FROM information_schema.columns o
    JOIN information_schema.columns l USING (table_name, column_name)
    WHERE o.table_schema = 'hl_old' AND l.table_schema = 'public' AND table_name = t.tab;
    CONTINUE WHEN cols IS NULL;
    BEGIN
      EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM hl_old.%1$I WHERE %3$I = $1',
        t.tab, cols, t.col) USING current_setting('hl.med');
      GET DIAGNOSTICS n = ROW_COUNT;
      IF t.step = 0 AND n = 0 THEN RAISE EXCEPTION 'no such medication in the dump'; END IF;
      IF n > 0 THEN RAISE NOTICE '%: % rows', t.tab, n; END IF;
    EXCEPTION WHEN foreign_key_violation THEN
      IF t.step = 0 THEN RAISE; END IF;
      RAISE NOTICE '%: left out, it points at something deleted since', t.tab;
    END;
  END LOOP;
END $$;
UPDATE medications SET updated_at = now() WHERE id = :'med';
UPDATE medication_intake_events SET updated_at = now() WHERE medication_id = :'med';
SET LOCAL client_min_messages = warning;
DROP SCHEMA hl_old CASCADE;
DROP EXTENSION postgres_fdw CASCADE;
COMMIT;
SQL
```

It prints how many rows of each table came back. Then:

```bash
docker compose restart app
docker compose exec db dropdb -U healthlog healthlog_old
```

The medication is as it was in the dump, so usually active, with its reminders
running: pause it in the web if it should stay archived. A few things do not come
back this way: its API tokens stay revoked, a seizure type that named it as its
rescue medication has to be given it again, rescue doses in the seizure diary no
longer point at it, and when a visit, condition or document it was linked to has
been deleted since, the links of that kind are left out (the output says so).

A medication that comes from Apple Health may be back in the list already: the
iPhone adds it again on its next sync, under a new id and without the old doses.
The block above then stops at a unique constraint and changes nothing. Delete the
new entry on the web first and run the block before the phone syncs again.

### From an off-host object

To restore from an **off-host object**, fetch and decrypt it from a source
checkout with the backup variables of the server that wrote it:

```bash
BACKUP_S3_ENDPOINT=... BACKUP_S3_BUCKET=... \
BACKUP_S3_ACCESS_KEY=... BACKUP_S3_SECRET_KEY=... \
BACKUP_ENCRYPTION_KEY=<the key the object was written under> \
pnpm dlx tsx scripts/restore-backup.ts 2026-05-08/user-<id>.json.enc /tmp/restored.json
```

Then upload `/tmp/restored.json` in Admin > Backups (up to 512 MB after
compression) and restore it from its row. When the account `<id>` no longer exists on this server, the upload
offers to put the copy into another account (next section).

Every restore, preview and upload checks first that this server holds every
application key the copy's content was written under, and refuses with the key
id named if not. Nothing is changed by a refused restore.

### Restoring an erased account

Once an account has been erased (its deletion window ended and the hourly purge
ran), its copies on this server and in the bucket are gone, but a file you kept
still holds the record: a disaster-recovery download, an off-host object you
fetched before it expired, or the person's own full backup. Uploading it in
Admin > Backups is refused at first, because the account it names no longer
exists, and the console then asks where the records should go:

- **A new account.** Type a username. The account is created without a
  password or email, as an ordinary account with the user role, and nobody
  can sign into it yet. Before handing it over, set its first password with
  **Reset password** in Admin > Users; the person can change it, add an email
  and enrol a passkey from their settings. The account is made before the
  file is read, with an `admin.user.create` audit row (`outcome: "created"`),
  and removed again when the file is refused, with an `admin.user.delete` row
  (`reason: "backup_upload_refused"`). When that row says `outcome: "failed"`,
  the removal did not happen and the account is left over, holding nothing:
  delete it in Admin > Users.
- **An existing account**, for someone who has signed up again. Pick the
  account and type its username to confirm. The account must hold no records
  yet: a restore replaces an account's records and does not merge them, so an
  account with even one record of any kind a copy carries is refused, with the
  kinds named. What signing up and the setup questions leave behind does not
  count (the setup answers and the cycle settings): the restore replaces both
  with the copy's. A reading or medication entered on setup's last screen is a
  record, and the account is refused until it is deleted, because the restore
  would delete it too. Managed profiles, accounts pending deletion and admin
  accounts are not offered: an admin account is the operator's, its settings
  are read under the operator's wider AI endpoint policy, and its role reaches
  every account, so another person's record does not go into it.

The file is then uploaded a second time, and its owner is changed to the chosen
account as it is read. Nothing else in the file changes. The stored copy is
then that account's copy in every respect but one: its preview, its download
and its restore are the ordinary ones, and **Restore** on its row brings
everything back under the chosen account. The one difference is that it is
stored as `RETARGETED_UPLOAD_<time>` rather than `MANUAL_UPLOAD_<time>`, and its
restore reads the file's settings as the file's author's, never as the
operator's: an AI endpoint on a private address comes back only when this host
grants it to ordinary accounts (`AI_PRIVATE_ORIGINS`), even if the account has
been made an admin since. The erased account's id is not stored, not in
the copy and not in the audit trail.

A copy whose own account still exists on this server can only go back into
that account; choosing a target for it is refused. The copy does not carry
what a restore never touches (below), so a returning person signs in fresh,
and the links of a managed profile to its guardians do not come back: a
restored managed profile is an ordinary account.

Once stored, the copy restores like any other: a restore run later, after the
account has gained records, replaces those too.

A file goes into one account only. Its records keep the ids they had in the
erased account, so once it has been restored into one account, restoring the
same file into a second account would write those ids twice. The upload still
stores the second copy, but its restore is refused with
`backup.restore.rows_exist_elsewhere` and rolled back, and nothing changes in
either account. To move the record to another account, delete the first
account (or its records) before restoring into the second.

### What a restore does not touch

API tokens, trusted devices, step-up elevations, known devices, clinician share
links and account grants are not in any copy. Neither are notification channels,
their per-event choices and push subscriptions. A restore on this server leaves
all of them as they are, so shared access and reminders carry on. The reasoning
per model is in `src/lib/export/backup-plan.ts`.

Some rows that are in no copy hang off a row the restore replaces. They stay
too, as long as what they belong to is in the copy: the GPS route and sample
series of a workout, the paragraph written about a workout whose figures come
back the same, the documents a share link shows, a rating given to a Coach
answer, the time a running snooze was set, and the record that a dose step was
removed. A document that was deleted since the copy comes back, but not on the
share links that showed it. A workout the copy holds under another key counts
as the same one when both are the same Apple Health session and no other
workout fits. Whatever finds no place is listed with its number in the result
and in the audit log. Previews, import job records and the like are
dropped and written again when needed; the list with the reasons is in
`src/lib/export/restore-set-aside.ts`.

## Off-host copies

| Variable                          | Required | Notes                                                                 |
| --------------------------------- | -------- | --------------------------------------------------------------------- |
| `BACKUP_ENCRYPTION_KEY`           | yes      | 64 hex chars or 32-byte base64; not the same as `ENCRYPTION_KEY`      |
| `BACKUP_S3_ENDPOINT`              | yes      | e.g. `https://<account>.r2.cloudflarestorage.com`                     |
| `BACKUP_S3_BUCKET`                | yes      |                                                                       |
| `BACKUP_S3_ACCESS_KEY`            | yes      |                                                                       |
| `BACKUP_S3_SECRET_KEY`            | yes      |                                                                       |
| `BACKUP_S3_REGION`                | no       | defaults to `auto` (Cloudflare R2)                                    |
| `BACKUP_RETENTION_DAYS`           | no       | not read by the app; the number to put in the bucket's lifecycle rule |
| `BACKUP_ENCRYPTION_PREVIOUS_KEYS` | no       | retired off-host keys, comma-separated, used for reading only         |

Objects are named `YYYY-MM-DD/user-<id>.json.enc`: the record as JSON,
gzipped and sealed with AES-256-GCM under `BACKUP_ENCRYPTION_KEY`, with the
object's own name as associated data and the key's id in the header.

The nightly database dump goes into the same bucket, as
`database/<host of APP_URL>/healthlog-<time>-daily.dump.enc` with its manifest
beside it, sealed the same way. The folder keeps the dumps of instances that
share a bucket apart. It is the copy that rebuilds a lost server
([disaster-recovery.md](disaster-recovery.md)).

**Permissions.** The worker needs `PutObject`, `GetObject`, `ListBucket`,
`DeleteObject` and `AbortMultipartUpload` (R2's Object Read & Write token covers
them). It deletes only two things: the objects of an account that was erased or
wiped, once the grace window has ended, and its own connection-test object. A
deletion the bucket refuses is retried every night and shown in Admin >
Backups > Off-host. The admin wipe of every account deletes nothing in the
bucket.

**Retention.** The app never expires objects by age. Set a lifecycle rule on
the bucket that covers both the account objects and `database/` (for example,
expire all objects after 30 days); Admin > Backups says when there is none.

**Checking it works.** Admin > Backups > Off-host shows, per account, when the
last object landed: fresh, due (one night missed), stale (two missed), never,
or no record yet. A night that uploaded nothing for anybody fails the job with
the bucket's own error. Accounts pending deletion are not uploaded and are not
listed. On the 1st of each month at 04:11, a drill downloads the newest object
of every account, decrypts it and checks its shape and keys. It restores
nothing.

**Rotating the off-host key.** Put the new key in `BACKUP_ENCRYPTION_KEY`, move
the old one to `BACKUP_ENCRYPTION_PREVIOUS_KEYS`, restart. Remove the old key
once the lifecycle rule has expired every object written under it.

## Keys a copy needs

A copy carries the database's ciphertext as stored, so it needs the
application keys it was written under, also after a rotation. Keep a retired
`ENCRYPTION_KEYS` entry until no copy you may still restore needs it. **Admin >
Encryption > Keys the backups still need** lists them, the database dumps
included: a dump needs the key that was active when it was taken, for as long
as it is kept on this server or in the bucket. Off-host objects also need
`BACKUP_ENCRYPTION_KEY` (or the previous key that wrote them).

## Size and memory

Writing, reading and restoring a copy streams: the record goes through a page
at a time, documents one at a time, and a stored copy is kept as sealed pieces
of about a megabyte. Memory does not grow with the record. An app
container of 1024 MB was enough in the test, but it is tight for an account with
about 1 GB of documents and millions of readings: use the default of 1536 MB or
more there.

A copy downloaded here can be uploaded again as long as the file is no larger
than 512 MB compressed; the browser compresses it on the way. An account with
more documents than that comes back from the copy on the server, or from a dump
of the whole database ([disaster-recovery.md](disaster-recovery.md)), so keep
such a dump for it. A reverse proxy in front of HealthLog has its own limit for uploads
(`client_max_body_size` in nginx, 100 MB on Cloudflare's free plan); where it
is lower, upload past the proxy, for example over the local network.

`BACKUP_MAX_STORED_MB` (default 2048) caps one account's stored copy. An account
past it fails alone, keeps its previous copy, and is counted as
`records_oversized`; the message names the setting.

Both backup passes note which account they are on. An account whose last
attempt never finished (the process died under it) is taken last on the next
run and named in Admin > Backups, so one record too large for the container
cannot keep everyone else from a copy.

A run that copied some accounts and failed on others completes, and says so the
same day: under failing jobs, on Admin > Backups with the count, and in the
recovery readiness (`last_failed`), which notifies the admins. The worker log
names the account.

## A restore that stops halfway

A restore is one transaction, so one that stops before its end changed
nothing. If the connection breaks at the very end, HealthLog looks up whether
the data was already replaced and reports the restore as done if it was. The
copy of the data from before is deleted only once it is certain that nothing
was replaced; until the database can be asked, the restore stays open. When the
server restarted or the database went away under it, a check every five minutes
finds the restore whose worker stopped reporting two minutes ago and starts it
again, once. The second time it is marked as failed and the account is free for
backups and a new restore. A restore whose transaction is still open in the
database is left alone, and one that was given up cannot commit any more, so
two restores never replace the same account at once.
