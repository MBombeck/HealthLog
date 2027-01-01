# Deploy ordering

Releases follow a calendar (`docs/contributing/release-policy.md`): a minor on
the first Saturday of the month, a patch on other Saturdays when there are fixes,
and an out-of-schedule release only for security, data loss or a broken
install. `:latest` therefore moves at most once a week, except for those.
Between releases, `main` collects merged fixes and every push to it publishes
`:edge` (amd64). A host that tracks `:edge` gets fixes before their release
and no promise beyond that; take a backup first, migrations do not run
backwards. Every night a green head of the next minor's release branch is
published as `:nightly` (multi-arch, signed); a host on it needs the
`backups` volume for the pre-migration dump and has no way back to an older
image without restoring that dump (`docs/self-hosting/channels.md`).
Production installs normally track a release tag or `:latest`.

Coolify handles the standard deploy ordering automatically: the
container image is pulled, `docker-entrypoint.sh` runs
`prisma migrate deploy` against the live database when a migration is
pending, and only then does the Next.js process bind to the listener.
This page documents the ordering explicitly for manual-rollback and
partial-deploy scenarios where the operator drives the steps by hand. The reader's version of the
update, with the release calendar and the way back, is
[Updates and deploy](https://docs.healthlog.dev/guides/updates-and-deploy/);
this page holds the operator detail and the notes for each release.

## Migration ordering

Migrations land **before** the new app container takes traffic. The
canonical command sequence on a single-instance host:

```sh
# 0. The way back: when the new image brings migrations, its entrypoint
#    first writes healthlog-<time>-pre-migration.dump into DB_BACKUP_DIR
#    (the `backups` volume of the published compose file). Without that
#    volume no dump is taken: run `pg_dump` yourself before step 1
#    (docs/ops/disaster-recovery.md). A migration is not undone by going
#    back to the previous image; the dump is the way back
#    (disaster-recovery.md, "Going back to before a migration"). Copy it
#    off the host if the host itself is what you are worried about.

# 1. Pull the new image. If you pin a version with HEALTHLOG_IMAGE_REF,
#    set it to the new one first.
docker compose pull app

# 2. Run the migrations with the new image before it takes traffic. Stop
#    the old container first (and a separate worker or web container), so
#    it never runs against the new schema. The
#    one-off container starts inside the stack, so it reaches the database
#    as `db` and gets the same environment as the app. Its entrypoint
#    applies the migrations and exits; a failed migration stops here.
docker compose stop app
docker compose run --rm app sh -c 'exit 0'

# 3. Recreate the app container so it picks up the new image.
docker compose up -d app
```

Step 2 takes the pre-migration dump too, in the one-off container, before it
migrates. When the backups directory is on its volume and that dump fails (a
full disk, most often), the entrypoint stops before migrating and says so;
free the space and run the step again, or set `DB_BACKUP_BEFORE_MIGRATE=false`
for one start without the dump. Without the `backups` volume the directory
is not writable, or it is the image's own and sits inside the container that
the update replaces; either way the log carries a warning, no dump is taken,
and the migrations run.

Use `docker compose run` rather than a plain `docker run` for step 2. A
plain `docker run` starts outside the stack's network, where `db` does not
resolve, and the entrypoint gives up after thirty seconds with "Database
not reachable". The entrypoint also runs the migrations on every boot, so
step 2 is optional; it is there for when you want to see the migration
result before the new container takes traffic.

The entrypoint runs every migration in a UTC session, the zone the app's own
connections use, whatever the database's default `TimeZone` is: it adds
`-c TimeZone=UTC` to the `options` parameter of `DATABASE_URL` for the Prisma
calls (an `options` value you set yourself is kept, with the pin after it).
Behind a connection pooler that refuses `options`, the
`DATABASE_SESSION_OPTIONS_DISABLED` switch turns this off along with the
app's own session settings; set the database or role default to UTC there
(`ALTER DATABASE healthlog SET timezone = 'UTC'`).

### A migration that timed out on a lock

Some migrations bound how long they wait for a table lock, so that a
long-running holder (most often an autovacuum that is preventing
transaction-ID wraparound, which does not step aside) cannot queue every
write to that table behind the migration. Migration `0412` waits at most ten
seconds for `measurements`. When the wait runs out, the boot log shows
Prisma's report followed by a line from the entrypoint:

```
Error: P3018
...
Migration name: 0412_measurement_hot_updates

Database error code: 55P03
...
HealthLog: migration 0412_measurement_hot_updates timed out waiting for a lock (55P03) and changed nothing; marking it rolled back and retrying in 15s (retry 1 of 5).
```

A marked migration that loses a deadlock against an app transaction
(`Database error code: 40P01`) is in the same state, its block rolled back
whole, and is handled the same way; the entrypoint's line then says
`was cancelled in a deadlock (40P01)`.

What happens on its own: such a migration is written so that a timed-out
attempt changes nothing, and it says so in its file
(`-- @retry-on-lock-timeout`). The entrypoint then marks that one migration
rolled back (`prisma migrate resolve --rolled-back`) and runs
`migrate deploy` again after 15, 30, 60, 120 and 240 seconds. The app starts
as soon as an attempt gets the lock. A later boot that finds the attempt still
on record (Prisma's `P3009`) reads the cause from `_prisma_migrations` and
does the same. A migration whose one statement builds an index concurrently
is retried the same way without the marker: a failed build leaves only an
INVALID index, which the next attempt drops first (below). Nothing else is
retried: any other failure, and a lock timeout in any other migration, stops
the boot exactly as before. How a migration file runs, and why that makes the
retry safe, is in [migrations/README.md](migrations/README.md).

The retries fit inside the container's health check: its start period is ten
minutes (`docker-compose.yml` and the image's own `HEALTHCHECK`), so failed
probes while the entrypoint is still migrating do not mark the container
unhealthy. The first probe that answers ends the start period, so a normal
boot is reported healthy within half a minute of the server listening.

If all five retries time out, the log ends with
`HealthLog: ERROR — migration … timed out on a lock 6 times in a row; giving
up.` and the container exits. Something has held the table for about eight
minutes. Find it:

```sh
docker compose exec db psql -U healthlog -c "
  SELECT pid, backend_type, state, now() - xact_start AS running, query
    FROM pg_stat_activity
   WHERE pid IN (SELECT pid FROM pg_locks
                  WHERE relation = 'measurements'::regclass)"
```

An `autovacuum: VACUUM … (to prevent wraparound)` row finishes on its own;
wait for it to disappear and start the container again (a restart policy does
that for you, and each boot retries). Anything else is a session you can
judge: a stuck client may be ended with `SELECT pg_terminate_backend(<pid>)`.
You never need to run `migrate resolve` by hand for this case.

### A migration failed

Prisma records a migration that failed and refuses to run anything after it
(`P3009`) until the failure is cleared. Before the pre-migration dump, the
entrypoint reads that record (`scripts/migrate-deploy.mjs --precheck`):

- A migration written to be run again (`-- @retry-on-lock-timeout`) whose
  stored log shows a lock timeout (`55P03`), a deadlock (`40P01`), a lost
  connection, or no log at all (the run was interrupted, for example by a
  container stop) is marked rolled back by the entrypoint, once, and the boot
  carries on. The same migration failing again is left to you. Every
  migration from 0585 on carries that line or is a lone concurrent index
  build, which the start also runs again (a guard test holds the rule), so a
  stop that cuts one off never needs you.
- Any other failed migration stops the boot with exit code 4. The log names
  the migration, the first lines Prisma recorded and the way out: the command
  below, or the dump from before the update when a part of the migration may
  already be in the database. No
  dump is written, nothing is migrated, and the container waits ten minutes
  before it exits, so a restart policy does not spin.

The check holds Prisma's migration lock while it reads and clears. A web and
a worker container that start together would otherwise each see the other's
running migration as interrupted; the second one now waits until the first
has finished migrating and clears nothing. It waits ten minutes at most (see
below).

When the log gives you the command, read the cause, fix it, then clear the
record and start again:

```sh
docker compose run --rm --entrypoint sh app -c \
  'NODE_PATH=/opt/prisma-cli/node_modules node /opt/prisma-cli/node_modules/prisma/build/index.js migrate resolve --rolled-back <migration_name>'
docker compose up -d
```

Only mark a migration rolled back when it changed nothing or is safe to run
again; for any other, restore the pre-migration dump
([disaster-recovery.md](disaster-recovery.md), "Going back to before a
migration"). The pre-migration dump itself is written once for a given
state: a start that finds a dump of the same image and the same newest applied
migration written within the last day does not write a second one.

If the log gave you the command and the next start then stops at that same
migration with `already exists` (for `0409_drop_plaintext_location`:
`column "home_lat" does not exist`), the first attempt had applied it and was
cut off before that was recorded. Run the command once more with `--applied`
in place of `--rolled-back`, then start again. Do this only for a migration
the log gave you the command for, never for one it told you to restore the
dump for.

### The migration lock is held

A start that finds Prisma's migration lock taken waits up to ten minutes for
it. When the lock is still held after that, the boot stops with exit code 4
and the log says

```
HealthLog: ERROR — Prisma's migration lock (advisory lock 72707369) was still held after 10 minutes, ...
```

Nothing was dumped or migrated. Either another container is still in a long
migration (its log shows it; let it finish), or a session that is gone still
holds the lock, typically after a container was killed and the database has
not noticed yet. Find the holder:

```sh
docker compose exec db psql -U healthlog -c "
  SELECT a.pid, a.state, a.client_addr, now() - a.backend_start AS connected
    FROM pg_locks l JOIN pg_stat_activity a USING (pid)
   WHERE l.locktype = 'advisory' AND l.objid = 72707369"
```

A session that belongs to no running container may be ended with
`SELECT pg_terminate_backend(<pid>)`. The container waits ten minutes before
it exits, and the restart that follows migrates as usual.

Behind PgBouncer in transaction mode the holder is often a pooled connection
that a stopped container used: the log says `another start is migrating this
database` although nothing else runs. Restart PgBouncer, then the app
(docs/self-hosting/scaling.md).

### Accounts that differ only in case

From 1.49.0 an e-mail address and a username are unique regardless of case,
because sign-in already treats `Name@host` and `name@host` as the same
address. Migration `0517` first counts the addresses and names that two
accounts on the instance share when case is ignored. When there are any, it
stops with

```
HealthLog 0517: 1 e-mail address(es) and 0 username(s) belong to more than one account when case is ignored; no account was changed.
```

and the container does not start. Nothing is merged or renamed for you. List
the accounts:

```sh
docker compose exec db psql -U healthlog -c "
  SELECT id, username, email, created_at FROM users
   WHERE lower(email) IN (SELECT lower(email) FROM users WHERE email IS NOT NULL
                           GROUP BY 1 HAVING count(*) > 1)
      OR lower(username) IN (SELECT lower(username) FROM users
                              GROUP BY 1 HAVING count(*) > 1)
   ORDER BY lower(email), lower(username), created_at"
```

Decide which account of each pair keeps the address or name and give the
other one a different one (`UPDATE users SET email = '…' WHERE id = '…'`).
The migration runs as one transaction, so the failed attempt changed nothing,
but Prisma keeps it on record as failed. Mark it rolled back, then start the
container again:

```sh
docker compose run --rm --entrypoint sh app -c \
  'NODE_PATH=/opt/prisma-cli/node_modules node /opt/prisma-cli/node_modules/prisma/build/index.js migrate resolve --rolled-back 0517_case_insensitive_identity_and_retention_indexes'
```

### A concurrent index build that failed

A migration that builds an index `CONCURRENTLY` (0477 is one) and fails
half-way, on a constraint violation, a cancel or a killed container, leaves an
INVALID index behind and its attempt on record as failed. Once you have mended
the cause and run `prisma migrate resolve --rolled-back <migration>`, the next
boot drops that INVALID index before it migrates, logs
`dropped the invalid index …`, and the re-run builds it again. Without that
step the re-run would find the index by name and skip it.

A build that is still running looks the same, INVALID with its migration not
yet finished. The boot therefore leaves every index alone while another
instance is migrating (it checks Prisma's migration lock first) and never
drops an index Postgres reports as being built, so a second container that
starts during the first one's migration cannot cancel it.

An INVALID index whose migration is already recorded applied is not touched at
boot. The boot names it on stderr with `WARNING — index … is INVALID`; rebuild
it with `REINDEX INDEX CONCURRENTLY "<index>";` when the database is quiet.

### The app's database role

The steps above run as the owner `DATABASE_URL` names: the dump, the
migrations and, after them, the job queue's own install or migration and the
setup of `healthlog_app_<database>_<hash>`, the role the app then connects as
([database-role.md](../self-hosting/database-role.md)). Neither the app nor
its queue ever runs a migration. A migration that creates a table needs
nothing more: the setup grants the role every table it lacks before the app
starts.

The queue schema `pgboss` stays the owner's. When an update brings a newer
pg-boss with a schema migration, the start runs it as the owner, including
its index builds, before the app starts; on a large queue that start takes as
long as the builds. Stop the old container (and a separate worker) before the
new one starts, as for any update with migrations. A web container and a
worker container that start together wait for each other on an advisory lock
and derive the same password. Without a restart policy, one of two containers
that start together can exit once with `deadlock detected`; start it again.
Going back to 1.46 runs as the owner, as 1.46
always did, and finds nothing in the queue schema it did not create.

### A Postgres minor update

A new Postgres minor (18.6 to 18.7, say) needs no dump and restore: the data
files stay as they are and only the `image:` line changes. Its release notes
can still ask for a step after the update, most often a rebuild of indexes
that a fixed bug may have damaged. Before you change the line, read the notes
of every minor you move past, and once the new container is up, do what they
ask for this schema:

- **GIN indexes.** The schema has one, `document_content_index_search_tokens_gin`
  behind the document search. It is small and rebuilds online:

  ```sh
  docker compose exec db psql -U healthlog -c \
    'REINDEX INDEX CONCURRENTLY "document_content_index_search_tokens_gin";'
  ```

- **GiST indexes with `gist_trgm_ops`, B-tree indexes on `char(n)`
  (`bpchar`), partitioned tables.** The schema has none of them.
- **`REINDEX TABLE` after a `missing chunk number` error.** Run it on the
  table the error names, if the log shows one.
- **A new full base backup.** The app's backups are `pg_dump` files, each a
  complete copy, so this applies only to a physical backup chain
  (`pg_basebackup`, incremental backups) that you run yourself beside them:
  start a new full one after the update.

### v1.51.0 notes

- Updating from v1.43.10 or older: take a `pg_dump` yourself before you pull
  the new image, and do not stop the container during its first start. Some
  migrations of that time commit statement by statement and cannot be run a
  second time, so a start that is cut off in one of them needs that dump to go
  on. Compose files of those versions have no `backups` volume, so the dump the
  start takes by itself is lost with the container.
- Rollback to v1.50.3: the way back is the pre-migration dump (see "Job queue
  schema 48 to 49" below), which loses what was entered since the update. If
  you switch only the image back and keep the migrated database, look at the
  side effects before you do. `0721` adds two entries, `SKIN_REACTION` and
  `OTHER`, that a v1.50 image cannot read: the side-effect list of a
  medication that has one fails, and so does every full backup of that
  account, the weekly copy included. Nothing is deleted and the nightly
  database dump still works, but the account gets no copy of its own until
  you update again. Before switching back, count them:
  `SELECT user_id, count(*) FROM medication_side_effects WHERE entry IN ('SKIN_REACTION','OTHER') GROUP BY user_id`.
  If any exist, stay on v1.51, restore the dump, or move those rows aside
  (copy them to a side table, then delete them) and put them back after the
  next update. With none, these two values change nothing for v1.50.
  v1.51 also adds fifteen measurement types that a v1.50 image does not know.
  Expect some: the start page asks how well you slept, and Garmin and Withings
  write activity minutes by themselves. For an account with one such row the
  measurement list, the dashboard, the analytics and the exports answer 500,
  and its full backup breaks off. Check, deleted rows too:
  `SELECT user_id, type, count(*) FROM measurements WHERE type IN ('SLEEP_QUALITY_SELF','MODERATE_ACTIVITY_MINUTES','VIGOROUS_ACTIVITY_MINUTES','EXTRACELLULAR_WATER','INTRACELLULAR_WATER','NERVE_RESPONSE_SCORE','PAP_USAGE','PAP_AHI','PAP_LEAK','PAP_PRESSURE','SCREEN_TIME','SCREEN_TIME_EVENING','PHONE_UNLOCKS','WHEELCHAIR_PUSHES','WHEELCHAIR_DISTANCE') GROUP BY user_id, type`.
  If any exist, stay on v1.51, restore the dump, or move those rows aside and
  back in the same way. Stop scripts that send these values first; v1.50
  refuses them.
  Two more values reach further than one list. `DMY_SLASH`, the date format
  with slashes, makes every signed-in request of that account fail on v1.50,
  the sign-in included. Set it back before you switch, which changes only how
  dates are written:
  `UPDATE users SET date_format = 'AUTO' WHERE date_format = 'DMY_SLASH'`.
  `CLINIC`, the source of a reading taken at a practice, breaks the start
  page, the analytics and the exports like the new types above. Check with
  `SELECT user_id, count(*) FROM measurements WHERE source = 'CLINIC' GROUP BY user_id`
  and move those rows aside in the same way.
  The category `GENERAL` of a side effect comes only with the two side-effect
  entries above.

### v1.50.3 notes

- `0585` adds the function `audit_logs_erase_all`, which the admin's "Delete
  all data" uses to clear the audit log. It changes no row.
- `0586` puts back the built-in mood tags, their groups and the cycle
  symptoms on an install where an admin's "Delete all data" took them, which
  v1.37.1 to v1.49.1 did, and later versions where the app runs as the
  database owner. It inserts missing rows only (71 at most) and leaves every
  existing one as it is.
- `0587` notes who made each clinician share link that is still open, read from
  the audit log, and revokes three kinds: links on a claimed profile from
  before the claim, links of a guardian who no longer looks after the profile,
  and links on a managed profile whose maker the audit log does not name. They
  stay revoked on an older image too. Links on ordinary accounts stay open.
- On an HTTPS install a remembered device asks for the second factor once
  more, because its cookie has a new name.
- Rollback to v1.50.2: switch the image back; it runs on the migrated
  database. It also runs its old cleanups again. The step cleanup on its
  first start folds each imported step day (Gadgetbridge, CSV, JSON) into a
  typed-in total and deletes the original, and the nightly dose cleanup can
  delete one of two real doses. The nightly tombstone cleanup also goes back
  to 75 days for a deleted dose that was taken or skipped, so its first run
  removes for good the ones v1.50.3 was still holding past that. Importing
  the same file again later does not bring a folded day back: the importer
  takes the deleted row for one you deleted and counts it as a duplicate.
  And archiving a medication in the iPhone app up to 1.7.3 deletes it again,
  with every dose; pause it on the web instead. A share link made after going
  back is not noted when you update again: on a managed profile it stops
  opening and a guardian makes a new one, and for a profile claimed in that
  time, look once through its share links.

### v1.50.0 notes

- `0566` names each Live Activity start by its own row. It adds
  `push_relay_deliveries.la_reported_at` and `devices.la_start_ids_at`
  (both nullable, no rewrite), marks every Live Activity start but each
  device's last one as reported (and the last one too when the device
  already registered a server-started Activity), and drops the four
  `devices` columns that held the last start (`la_start_ref`,
  `la_started_medication_id`, `la_started_slot`, `la_started_at`). The
  update touches only `LIVE_ACTIVITY_START` rows. One transaction, 5 s lock
  wait, retried on boot after a timeout. An image before v1.50.0 needs
  those four columns back (see Rollback below); added empty, they read as
  "no start on record", and at worst a dose's Activity starts once more.

### v1.49.0 notes

The sequence above covers this release, with one possible stop (`0517`, see
below). It brings thirty-nine migrations, `0514` to `0561` (`0516`, `0523`,
`0527`, `0528`, `0541`, `0548`, `0550`, `0552` and `0555` do not exist), so
the boot log says `39 database migrations pending`. Copy the pre-migration
dump of step 0 off the host before you start: it is the way back.

Seven migrations touch data you already have:

- `0515` merges doses recorded twice for one slot. Of each slot's live rows
  it keeps the one that records a take, else a skip, else the oldest pending
  row, and soft-deletes the rest (clearing `deleted_at` restores one); a
  merged take that took units off a pack gives them back and loses its
  `inventory_consumption` stamp. It clears the auto-miss mark on doses that
  were taken or skipped, installs a trigger that keeps it cleared, rewrites
  legacy single-time schedules with a dose window into `times_of_day` and
  `dose_windows`, and replaces the slot's unique index
  `(user_id, medication_id, scheduled_for, source)` with one on
  `(user_id, medication_id, scheduled_for)`: one live dose per slot,
  whoever writes it.
- `0517` makes e-mail address and username unique regardless of case. It
  takes `LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE` before it counts
  the clashes, so a v1.48.5 container that still runs cannot add a clashing
  account between the count and the index build. Its writes to `users`
  (sign-ups, account changes) wait until the file commits; the migration
  itself waits at most its 10 s `lock_timeout` for the lock, and the boot
  retries it on a timeout. When two accounts already share an address or name, it
  stops before changing anything and the container does not start; see
  "Accounts that differ only in case" above. Existing addresses are not
  rewritten; new and changed ones are stored in lower case. It also drops
  six duplicate indexes, builds four small retention indexes, and adds a
  shape CHECK to day keys stored as text. A column holding a key that does
  not fit gets the CHECK `NOT VALID` and the count as a warning, instead of
  a failed start.
- `0529` lowers APNs device tokens. It takes
  `LOCK TABLE "devices" IN SHARE ROW EXCLUSIVE MODE` before it lowers them,
  so writes to `devices` from a v1.48.5 container (a device registering, its
  `last_seen` stamp) wait until it commits; the migration waits at most 5 s
  for the lock, and the boot retries it on a timeout. Where two
  devices hold one token in different case, the one seen most recently keeps
  it; the other loses its token and environment and registers again on its
  next launch. A unique index on `lower(apns_token)` refuses a second
  spelling of one token from then on.
- `0543` adds `cycle_symptom_links.source` (`measurement_source`,
  `NOT NULL DEFAULT 'MANUAL'`, a catalog change without a rewrite) and
  backfills it: a link on a day whose `cycle_day_logs.source` is not
  `MANUAL` takes the day's source, every other link keeps `MANUAL`. An
  Apple Health day write then replaces only the links it wrote, and a
  symptom logged by hand on the same day stays.
- `0546` records who deleted a synced row. It adds a nullable
  `apple_health_deleted_at` to `measurements`, `mood_entries`,
  `symptom_events`, `medication_intake_events` and `cycle_day_logs`
  (metadata-only, no rewrite). Rows deleted before the update read as
  deleted in HealthLog, so a phone that sends them again after a reinstall
  is refused rather than writing them back; `0557` then sorts out the ones
  the phone itself had reported deleted. It drops the workout and ECG
  ledger `apple_health_tombstones` from `0511`: those rows can only be
  deleted in Apple Health, so a sample that comes back there is written
  again.
- `0551` adds `app_settings.server_setup_completed_at` and
  `server_setup_steps_json` (both nullable, no rewrite) and stamps the
  first-admin server setup as finished on an instance that already has
  accounts, with one `UPDATE` of the single `app_settings` row. An upgrade
  therefore never offers the setup to a server that has been running; a
  fresh install has no account when the migration runs, keeps `NULL`, and
  offers the setup to its first admin. It stays reachable from Admin >
  System status either way.
- `0557` backfills the origin `0546` could not know. A tombstone from before
  the update is stamped as deleted in Apple Health
  (`apple_health_deleted_at = deleted_at`) when the audit log proves it: it
  lies in the window of one `<domain>.delete.by_external_ids` request (the
  ten minutes up to five seconds past the audit row, and after the account's
  previous request of that domain), it is an Apple Health row with an
  `external_id`, and the window holds exactly as many such unstamped
  tombstones as the request says it deleted. Any other count leaves the
  whole window as `0546` set it, refused, which is the safe side for a
  deletion a person made. It changes no schema and writes nothing but that
  column on `measurements`, `mood_entries`, `symptom_events`,
  `medication_intake_events` and `cycle_day_logs`: `updated_at` and
  `sync_version` stay, so no tombstone goes down the sync feed again. The
  five `UPDATE`s run in one transaction under a ten-minute
  `statement_timeout` and lock only the rows they stamp, so readers and
  other writers carry on. A run that is cut off has changed nothing, and a
  second run stamps nothing new. An instance no phone ever reported a
  deletion to has no such audit rows and nothing is written.

Four more change data only on a host that ran a 1.49 pre-release. Coming from
1.48, the columns and tables they touch are created earlier in the same
update and hold nothing:

- `0539` encrypts the pregnancy state at rest. It adds
  `cycle_profiles.pregnancy_encrypted` (one AES-256-GCM envelope the app
  writes, holding the state and its three days), then drops the plaintext
  columns `0533` added, `reproductive_state`, `pregnancy_start_date`,
  `pregnancy_due_date` and `delivery_date`, with their three day-key CHECKs,
  and drops the enum `cycle_reproductive_state`. `postpartum_weeks` stays. A
  state set under a pre-release is cleared, because SQL cannot seal it with
  the application's key; its owner sets it again.
- `0540` adds `created_by_id` to `care_calendar_feeds` and
  `emergency_card_links`, backfills it with `user_id` (every existing link
  was made by its owner), sets it `NOT NULL`, and adds an index and a
  cascading foreign key to `users` for each. A link a guardian makes for a
  managed profile ends when that guardian's grant does.
- `0556` adds `app_settings.push_relay_decision` (nullable text with a CHECK
  for `on` and `off`), the answer to the one-time relay question. One
  `UPDATE` of the single `app_settings` row stamps `on` where the server is
  already registered at the relay, so its admin is not asked what the switch
  already answered. Coming from 1.48 no registration exists, the column
  stays `NULL`, and an admin is asked after the update, unless the server
  has its own Apple key or sets `PUSH_RELAY_MODE=off`. No rewrite; the
  migration waits at most 5 s for its lock, and the boot retries it on a
  timeout.
- `0558` adds `devices.la_start_ref` and `devices.relay_conflict_at` (both
  nullable) and, on `push_relay_registrations`, `bad_signature_count`
  (`INTEGER NOT NULL DEFAULT 0`, a catalog change without a rewrite),
  `status_checked_at` and `relay_status`. One `UPDATE` stamps
  `relay_conflict_at` with the time of the migration on each device whose
  relay binding is in conflict, so it gets the full 30 minutes before the
  server asks it for a fresh binding. Same 5 s lock wait and retry.

The rest is additive: enum values for Apple Health workout effort and sport
quantities (`0514`, `0519`), nullable columns or columns with a default
(`0520`, `0521`, `0525`, `0526`, `0530`, `0533`, `0536`, `0537`, and
`devices.local_runway_until` in `0542`, `push_data_changes.intake_sync_owed_at`
in `0544`, `live_activity_tokens.relay_started BOOLEAN NOT NULL DEFAULT false`
in `0545`, `measurements.stats_computed_at` in `0547`, `users.medicine_registry`
and `medications.leaflet_url` in `0549`, `users.show_nav_counts BOOLEAN NOT
NULL DEFAULT true` in `0559`, `push_relay_deliveries.medication_id` and
`slot_instant` with their index in `0560`), and new tables (`0522`, `0524`,
`0531`, `0532`, `0534`, `0535`, and `ai_job_failures` in `0553`, which holds
why background AI work last stopped for a record: closed reason codes only,
cleared by the next success, cascading with the account).
`0554` gives each settings document its own lock token. It adds eight
`*_revised_at` columns to `users` and `about_me_revised_at` to
`user_health_profiles`, all `TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`
(a catalog change without a rewrite), and a `BEFORE UPDATE` trigger on each
table that moves a document's revision when its value changes. Nothing
stored is rewritten. A browser or app that read one of those settings before
the update gets a single 409 on its next save, reads again, and saves.
`0545` is metadata-only: existing Live Activity rows read `false`, and relay
updates go only to an Activity the server started over the relay. `0538`
only drops an index on `live_activity_tokens` that another index already
covers. `0561` only drops `NOT NULL` from
`live_activity_tokens.medication_id`, a catalog change on a table new in this
release. `0518` builds an index on `measurements` `CONCURRENTLY` at boot.
Writes carry on, but on a very large table the build can take a while; the
app's healthcheck allows ten minutes for the start. If it is interrupted,
see "A concurrent index build that failed" above.

New variables, all optional and on the compose whitelist:
`HEALTH_CONNECT_WEBDAV_PRIVATE_ORIGINS` (a WebDAV or Nextcloud server on
your own network for the scheduled Health Connect fetch), and
`PUSH_RELAY_MODE`, `PUSH_RELAY_URL`, `PUSH_RELAY_KEYS`,
`PUSH_RELAY_LIVE_ACTIVITY` ([push-relay.md](../integrations/push-relay.md)).
The relay is off until an admin turns it on: after the update an admin is
asked once, on the dashboard and the admin start page, and No is final until
someone switches it on in Admin > Push and channels. A server that turned
it on under a 1.49 pre-release is asked once, on the relay card, to read and
confirm the updated relay text; the relay keeps working until then. Live
Activity start and update go over it only with `PUSH_RELAY_LIVE_ACTIVITY=on`
and a second consent on the device. `pnpm check-env` reports all five.

Steps:

1. Before the update, check for accounts that differ only in case with the
   query under "Accounts that differ only in case". Resolve any pair first,
   and `0517` will not stop the start.
2. Follow the sequence above.
3. List the day-key columns `0517` could only check `NOT VALID`. Nothing
   breaks, but those rows were written in a wrong shape and are worth a look:

   ```sh
   docker compose exec db psql -U healthlog -c "
     SELECT conrelid::regclass AS table_name, conname FROM pg_constraint
      WHERE conname LIKE '%\\_day\\_key\\_shape' AND NOT convalidated"
   ```

A stop in `0517` is not a reason to roll back. The migration refuses to run
while two accounts share an e-mail address or a username when case is
ignored (`HealthLog 0517: … belong to more than one account when case is
ignored`), and nothing was changed: the file is one transaction. Resolve each pair with the
query under "Accounts that differ only in case", mark the migration rolled
back as described there, and start again.

Rollback to v1.48.5: restore the pre-migration dump with the v1.48.5 image,
following disaster-recovery.md, "Going back to before a migration", and pin
the image there with `HEALTHLOG_IMAGE_REF=:v1.48.5` (the leading colon is
part of the value; `@sha256:<digest>` pins the digest instead). Anything
written since the update is lost, so decide early. Stop a separate worker
container too, if you run one. Switching the image back alone is not enough:

- After `0515`, v1.48.5 writes a dose for a slot another source already
  holds as a second row, and the new index refuses it, so that write fails.
- After `0517`, v1.48.5 stores an address or username in the case it is
  typed, and the unique indexes on `lower(email)` and `lower(username)`
  refuse a case variant of one another account holds: the write fails with
  `P2002` (registration answers 409). That refusal is what the indexes are
  for, so the steps below leave them in place.
- After `0529`, v1.48.5 stores an APNs token in the case the app sends it,
  and the index on `lower(apns_token)` refuses a token another device
  already holds in other letters.
- Readings of the new measurement types (`WORKOUT_EFFORT_SCORE`,
  `ESTIMATED_WORKOUT_EFFORT_SCORE`, `PHYSICAL_EFFORT`, `CYCLING_DISTANCE`,
  `ROWING_DISTANCE`, `ROWING_SPEED`, `RUNNING_SPEED`, `RUNNING_POWER`,
  `RUNNING_GROUND_CONTACT_TIME`, `RUNNING_VERTICAL_OSCILLATION`,
  `RUNNING_STRIDE_LENGTH`) may not decode in the v1.48.5 image, whose client
  does not know them.

Only the dump undoes these; the old image runs on top of them, but they stay
as the migration left them:

- `0515` rewrites rows in place: merged doses are soft-deleted with their
  `inventory_consumption` cleared and their units refunded to the pack, the
  auto-miss mark is cleared, and legacy schedules are rewritten into
  `times_of_day` and `dose_windows`. The previous values are not kept.
- `0529` overwrites every mixed-case token with its lower-case form and
  clears the token and environment of the device that lost a clash.
- `0514` and `0519` add enum values with `ALTER TYPE … ADD VALUE`, which
  PostgreSQL cannot drop. The values alone do not trouble v1.48.5; a reading
  of one of those types does, and short of the dump it can only be moved
  aside.

No other migration needs the dump. `0517` rewrites no row, and its indexes
and CHECKs can be dropped. `0539` drops columns and an enum, and `0540` and
`0543` add `NOT NULL` columns, but v1.48.5 never reads the dropped columns,
`0540`'s tables are new in this release, and `0543`'s column has a default
that covers v1.48.5's inserts. Nothing is renamed. `0551`'s columns are
nullable, `0553` is a table v1.48.5 never touches, and `0554`'s columns have
a default while its triggers only stamp columns v1.48.5 does not read.
`0556` and `0558` add columns v1.48.5 never reads, the one `NOT NULL` among
them with a default and on a table new in this release, and `0557` writes
only a column v1.48.5 does not know. Every
other migration is harmless to the old image, which ignores what it does not
know. If the dump
is gone, or too much has been written since, switch the image back only
after these three steps, run as the database owner:

```sql
DROP INDEX IF EXISTS "medication_intake_events_user_med_slot_live_key";
CREATE UNIQUE INDEX IF NOT EXISTS "medication_intake_events_user_med_slot_source_live_key"
  ON "medication_intake_events" ("user_id", "medication_id", "scheduled_for", "source")
  WHERE "deleted_at" IS NULL;
DROP INDEX IF EXISTS "devices_apns_token_lower_unique";
```

and check that no reading of the new types exists
(`SELECT type, count(*) FROM measurements WHERE type IN (…) GROUP BY type`
with the eleven names above). If any do, stay on v1.49.0 or move those rows
aside, as described for v1.48.2. The next upgrade to v1.49.0 does not
rebuild the two dropped indexes, since its migrations are already on
record; build them again by hand with the definitions in `0515` and `0529`.

### v1.48.4 notes

No migration and no step by hand for the symptom change. The cap on active
symptoms a person named rises from 8 to 30 (`limit` on
`GET /api/symptoms/definitions` says so), and the correlations take at most
eight symptom channels: the active symptoms with the most occurrences in the
analysis window, built-in and own alike.

Rollback to v1.48.3: switch the image back. An account that keeps more than
eight named symptoms active keeps them and can log against all of them, but
cannot add or show another named one until it hides enough to fall below
eight, and its correlations go back to the first eight in display order,
own symptoms before built-in ones.

### v1.48.3 notes

The sequence above covers this release; no step by hand is needed, but take
a database dump before upgrading: one migration deletes rows for good.

- Migration `0512` adds `users.ai_local_model` and copies the model a Local
  provider ran on into it. Additive; `ai_model` is left as it was.
- Migration `0513` merges Apple Health export workout duplicates. Every
  export workout that carries its activity type is keyed on that type and
  its UTC start and end; of each group the oldest row is kept (a route, a
  heart-rate series, an insight or an empty total it lacks moves over from a
  copy, personal records follow it) and the copies are **hard-deleted**. It
  also soft-deletes Apple Health lab results that duplicate a stored number
  as a censored text (`<5` beside a 5 taken at the same instant in the same
  unit); those come back by clearing `deleted_at`.

Restoring a backup written before this release collapses the same workout
copies on the way in, so they do not return.

Rollback to v1.48.2: switch the image back. The app runs on the migrated
schema; the new column is ignored. Two things do not undo themselves:

- The v1.48.2 importer keys export workouts the old way, so re-importing an
  export under it creates the workout duplicates again. Stay on v1.48.3 for
  export imports, or expect to clean up after the next upgrade.
- The deleted workout copies come back only from the dump or a backup taken
  before the upgrade; the kept row holds the same session.

### v1.48.2 notes

The sequence above covers this release; no step by hand is needed. Both
migrations are additive.

- Migration `0510` adds `symptom_definitions.code` and four columns to
  `symptom_events` (`source`, `external_id`, `end_at`, `deleted_at`), with a
  unique index on `(user_id, code)` and one on `(user_id, source,
external_id)`. Existing rows keep their meaning: `source` defaults to
  `MANUAL`, the rest stay NULL.
- Migration `0511` adds eight values to `measurement_type`
  (`LOW_CARDIO_FITNESS_EVENT`, `MENOPAUSAL_STATE`, `BLEEDING_AFTER_MENOPAUSE`,
  `INSULIN_DELIVERY`, `INHALER_USAGE`, `FEV1`, `FVC`, `PEAK_EXPIRATORY_FLOW`)
  and `LOW_FITNESS` to `rhythm_classification`, re-creates the event-type
  CHECK with the new event type in it, and creates the empty table
  `apple_health_tombstones`.

How the deletion ledger works: when the phone reports an Apple Health
workout or ECG deleted (`DELETE /api/workouts/by-external-ids`,
`DELETE /api/insights/ecg/by-external-ids`), the row goes and its HealthKit
sample id gets a line in `apple_health_tombstones`. Each ingest reads that
ledger inside the transaction that inserts, under a per-account advisory
lock the delete also takes, so a late re-post of a deleted sample answers
`duplicate` and writes nothing. Imported symptom occurrences keep their own
tombstone instead (`symptom_events.deleted_at`). The nightly soft-delete
purge removes ledger lines and symptom tombstones after the shared 75-day
retention, so a deleted Apple Health sample stays deleted for 75 days.
Disaster-recovery backups carry the ledger; portable files do not.

Rollback to v1.48.1: switch the image back, with care on three points.

- Symptom occurrences imported from Apple Health and deleted since
  (`deleted_at` set) reappear in v1.48.1, which does not know the column.
  A re-post after the next upgrade still answers `duplicate`.
- The v1.48.1 definition cap counts every active definition, built-in ones
  included, so an account with eight named symptoms plus imported built-ins
  cannot add another named one until it hides some.
- Rows of the new measurement types and the `LOW_FITNESS` verdict may not
  decode in the v1.48.1 image, whose client does not know the enum values; a
  read that meets one can fail. Before switching back, check
  `SELECT type, count(*) FROM measurements WHERE type IN ('LOW_CARDIO_FITNESS_EVENT','MENOPAUSAL_STATE','BLEEDING_AFTER_MENOPAUSE','INSULIN_DELIVERY','INHALER_USAGE','FEV1','FVC','PEAK_EXPIRATORY_FLOW') GROUP BY type`.
  If any exist, either stay on v1.48.2 or move those rows aside (copy them
  to a side table, then delete them) and put them back after the next
  upgrade. The ledger table and the new columns are ignored by the old image.

### v1.48.0 notes

The sequence above covers this release; no step by hand is needed. Every
migration in it is additive or deletes rows only, so the v1.47.6 image keeps
working beside the new schema during the switchover and after a rollback.

- Migration `0503` removes the Fitbit integration's data, not its shape. It
  marks each account that still had a Fitbit connection (for the one note on
  Settings > Integrations), then deletes every row of `fitbit_connections`
  (with the sealed OAuth tokens) and `fitbit_oauth_states`, empties
  `users.fitbit_client_id_encrypted` and `fitbit_client_secret_encrypted`,
  and deletes the integration's status and watchdog rows. The tables and
  columns stay, empty, so the previous image still reads every user row;
  the next minor release drops them. The tokens are gone for good: the
  pre-migration dump is the only copy, and Google turned the Fitbit Web API
  off on 30 October 2026, so they no longer work anyway. Imported Fitbit
  readings stay.
- Migration `0500` builds a unique index on `lab_results` without
  `CONCURRENTLY`. Lab writes wait for the build, a few seconds on a large
  table; nothing else does.
- Migration `0505` builds a partial index on `measurements` concurrently, in
  its own file (see "A concurrent index build that failed" above if a
  deploy is interrupted during it).
- The other migrations add columns (`0499`, `0502`, `0506`, `0508`) and
  create tables and types (`0501`, `0504`, `0507`, `0508`).

Rollback to v1.47.6: switch the image back. The schema needs nothing: no
column or table the old image reads was dropped. What the old image does
not know stays in place and unused (the seizure diary, named provider
chains, nutrient targets, lab import keys, the GLP-1 step ids), and comes
back into use when you deploy v1.48.0 again. Fitbit stays disconnected: the
old image shows the card as not connected, and a Fitbit sync it starts
fails at Google, which turned the API off.

### v1.46.0 notes

- **Postgres 18.** The compose file moves the bundled database from
  Postgres 16 to 18. The first `docker compose up -d` with the new compose
  file runs `db-upgrade`, which copies the database into a new
  `postgres-data` volume, checks every table's row count, and only then lets
  the app start; the old `pgdata` volume stays as it was, as the way back.
  Pulling only the new image with the old compose file keeps 16, which this
  release still runs on. Details, rollback and the steps for a database you
  run yourself: [postgres-major-upgrade.md](postgres-major-upgrade.md).
- Migration `0485` drops `preview_features_json` from `users`, the same
  pattern as `0430` in v1.44.0 below: do not run the previous image beside
  the new schema. The sequence above stops the old container first; a
  web/worker split stops both roles before the first new container starts.
- Migration `0487` drops four columns from `app_settings`
  (`encryption_key_backup_confirmed_at`, `_key_id`, `_fingerprint` and
  `_by_user_id`) after carrying the confirmation they held into the new
  `recovery_kit_confirmations` table. The previous image reads those columns
  on nearly every request that loads the instance settings and fails once
  they are gone, so the same rule holds: never run it beside the new schema.
- The other migrations create tables (`0486`, `0487`), add columns
  (`0480`, `0482`, `0483`, `0488`, `0489`) and build two indexes: `0477`
  concurrently on `measurements`, `0488` without `CONCURRENTLY` on `users`,
  which is small enough that the short lock does not matter. Three touch
  rows: `0476` links API-written measurements to their token on accounts
  that have exactly one measurement token, and `0478`/`0479` give PDFs whose
  preview or text read failed one more attempt. On a prod-sized copy all of
  them together finished in under a second.
- **Rolling back to v1.45 while accounts are pending deletion.** v1.46 keeps
  a deleted account, a deleted managed profile and a data wipe's copy for a
  grace window (`0488`). v1.45 knows none of that: an account pending
  deletion can sign in again with its password and every background job runs
  for it again, nothing ever erases it, a wipe's off-host purge held to the
  end of its window runs at once, and v1.45's wipe deletes the copies taken
  before earlier wipes. Before going back, list the accounts with
  `SELECT id, username, deletion_purge_at FROM users WHERE deletion_requested_at IS NOT NULL;`
  and either undo each deletion in the admin users list or let the purge
  finish them first; after coming forward again, delete any that should
  still go.

### v1.45.0 notes

A single-container install (`HEALTHLOG_PROCESS_TYPE=all`, the shipped
compose file) needs no action: the sequence above applies the one migration
and the job-queue upgrade on the first boot.

- Migration `0471` adds one nullable column to `healthkit_type_syncs`. It is
  additive and rewrites no rows.
- The job queue library moves its own schema from version 45 to 46 (new
  columns on its queue table, four indexes built concurrently afterwards).
  Only a worker process runs that upgrade; a web-only process opens its
  send-only connection without migrating and refuses a schema older than
  its own (`pg-boss database requires migrations`), so it cannot queue
  anything until the upgrade has run. A web/worker split therefore deploys
  in this order: stop both roles, start the new **worker** and wait until its
  startup log line carries `"reminder_worker": "started"`, then start the new
  web containers.
  The other order leaves the web containers without a queue (imports and
  document reads answer `503 Background worker is not running`) until they
  are restarted after the worker. An old web container left running beside
  the upgraded schema loses its queue the next time it reconnects.
- The shipped compose file gives the app `stop_grace_period: 120s`, so a
  redeploy lets running jobs, and a migration that is running when the image
  is swapped, finish instead of being cut off after Docker's default ten
  seconds. A forked or older compose file with a shorter period loses
  nothing: a migration cut off by the stop is marked rolled back and applied
  again on the next start, since every migration from 0585 on is written to
  be run again (see "A migration failed").

### Job queue schema 48 to 49 (v1.51.0)

The job queue library (pg-boss 12.43) moves its own schema from version 48
to 49. The start runs it as the owner before the app starts, like every queue
upgrade since 1.46 (see "The app's database role" above).

- **What changes.** One function is replaced, and one index, `job_common_i18`
  on `pgboss.job_common`, is built without blocking the table. It covers only
  waiting jobs that belong to a group (the history imports), so it is small,
  but the build reads the job table once. No row is rewritten. The boot log
  says `HealthLog: queue schema migrated as the owner` once.
- **Order.** Stop the old container, and a separate worker or web container,
  before the new one starts. A new web container refuses a queue schema that
  is still at 48, so in a web/worker split the worker starts first.
- **Going back** means restoring the dump taken before the update, as for
  every release with migrations ([disaster-recovery.md](disaster-recovery.md),
  "Going back to before a migration").

### Job queue schema 46 to 48 (the release after v1.49.1)

The job queue library (pg-boss 12.40) moves its own schema from version 46
to 48. The start runs it as the owner before the app starts, like every
queue upgrade since 1.46 (see "The app's database role" above).

- **Back up first, by hand.** The release brings no Prisma migration, so the
  container takes no pre-migration dump by itself, even with the `backups`
  volume. Take one before pulling the new image:
  `docker compose exec -T db pg_dump -U healthlog -Fc healthlog > healthlog-before-update.dump`.
- **What changes.** Two nullable columns, `pgboss.schedule.sent_on` and
  `pgboss.queue.paused_on`, added in one transaction under the queue's
  advisory lock (waiting at most 30 seconds for the table locks). No row is
  rewritten, no index is built and `pgboss.job` is not touched, so the step
  takes well under a second whatever the size of the job table. The boot log
  says `HealthLog: queue schema migrated as the owner` once.
- **What to expect at first start.** Cron jobs are now inserted by the
  schedule check itself instead of passing through the internal
  `__pgboss__send-it` queue; jobs that were still waiting there are passed
  on. The worker stores every schedule again on boot, as it always does; an
  unchanged schedule keeps its place, so nothing is sent twice and nothing
  is skipped. A few minutes after the start,
  `SELECT name, sent_on FROM pgboss.schedule ORDER BY sent_on DESC NULLS LAST;`
  shows `sent_on` moving for the schedules that run every few minutes.
- **Order.** Stop the old container, and a separate worker or web container,
  before the new one starts. An old container that starts or reconnects
  beside schema 48 refuses its queue with `pg-boss database requires
migrations`.
- **Going back** to v1.49.1 means restoring the dump with the v1.49.1 image
  (`HEALTHLOG_IMAGE_REF=:v1.49.1`; [disaster-recovery.md](disaster-recovery.md),
  "Going back to before a migration"). The older image finds a queue schema
  newer than its library and will not run its queue as the app role; do not
  start it on the upgraded database.

### v1.44.0 notes

Migration `0430` drops the `insights_cached_text` column from `users`. A
process still running the previous image selects that column on every full
user read and fails once it is gone, so do not run old and new containers side
by side across this release: stop the old app container, let the new one
apply the migrations, then start it (the sequence above does this on a single
host). A web/worker split deployment stops both roles before the first new
container starts. Rolling back to an image older than v1.44.0 needs the column
back first (see Rollback below).

### v1.11.0 notes

Migrations `0110`–`0114` are additive (new tables / columns for the
WHOOP provider hub, the longitudinal coach, and the clinician FHIR
record). They require no special steps — `prisma migrate deploy` runs
them in order on boot like any other.

WHOOP introduces two optional instance env vars, `WHOOP_REDIRECT_URI`
and `WHOOP_WEBHOOK_SECRET` (the path-segment secret of the WHOOP webhook
URL; the body signature is checked against each user's WHOOP client
secret). Per-user WHOOP client id/secret live in Settings, not
in the environment. See `docs/integrations/whoop.md`. The shipped
`docker-compose.yml` already whitelists both under `environment:`; only
a forked or older compose file needs them added by hand, since vars not
on the whitelist never reach the container.

### What goes wrong if you reverse it

If the new app container starts before migrations run, the legacy
schema is missing the columns / indexes / enum values the new code
expects. Symptoms: Prisma client throws `P2022 column does not exist`
on the first query that touches the new shape, the request path 500s,
and the dispatcher logs fill with the same error until the migration
catches up. Health checks usually keep the container marked "healthy"
because `/api/version` doesn't exercise the affected tables — so a
naïve load balancer will happily route real traffic into the broken
shell.

### Rollback

Going back to the previous image is only safe when the update brought no
migration, or when the release's notes above say so. A migration is not undone
by the older image, and nothing stops that image from starting on the newer
database: it serves, and fails where it meets something it does not know. From
v1.51 on it logs a warning, `this database was updated by a newer HealthLog`;
an older image says nothing. A list that holds
a reading of a type the older version has no name for answers 500, for one,
and it writes rows in shapes the newer version no longer reads.

To go back, restore the pre-migration dump with the previous image; the steps
are in
[`disaster-recovery.md`](disaster-recovery.md#going-back-to-before-a-migration).
What was recorded since the update is lost with it.

If the data has to stay and the older version has to run all the same, these
are the traps of past releases:

- Dropped columns have to come back first, by a fresh forward migration
  (`pnpm prisma migrate dev --create-only --name vX_Y_Z_rollback_<col>`). For
  v1.46.0 that is `users.preview_features_json` (`0485`) and the four
  `app_settings.encryption_key_backup_confirmed_*` columns (`0487`); the key
  backup confirmation then has to be given again on v1.45. For v1.50.0 it is
  the four `devices.la_start*` columns of `0566`. Never
  `migrate resolve --rolled-back` against production without a fresh `pg_dump`.
- From v1.40.2 or later to v1.40.1 or earlier: an account that saved the Coach
  lookback "Last year" reads its whole Coach preference blob as defaults on
  the older version, metric exclusions included, until the setting is saved
  again. Ask affected accounts to pick another lookback before the rollback,
  or re-save their exclusions after it.

## Catalog templates

The TrueNAS catalog bot follows new image tags on its own, so a routine
release needs nothing there. These changes do need a matching pull request to
`truenas/apps` (`ix-dev/community/healthlog/`) in the same release cycle, and
an update to `docs/self-hosting/unraid/healthlog.xml` and
`docs/self-hosting/portainer/templates.json`:

- a new required environment variable, or a new format or minimum for an
  existing one (the form validates the secrets);
- a changed listening port, health check path or health semantics, or start
  time beyond the template's five-minute start period;
- a required PostgreSQL major version, or an extension the stock `postgres`
  image does not ship;
- any other change to the compose shape: a new container, a volume the app
  must write to, a different user.

The catalog app sets `HEALTHLOG_PLATFORM=truenas`, `PORT`, `HOSTNAME`,
`DATABASE_URL`, `ENCRYPTION_KEY`, `API_TOKEN_HMAC_KEY`, `APP_URL`,
`NEXT_PUBLIC_APP_URL` and `SESSION_COOKIE_SECURE`; everything else reaches it
through the form's additional environment variables. See
`docs/self-hosting/truenas.md` for the operator side.

## Verify the served version

The queued-deploy status is **not** the source of truth — the version
`/api/version` actually answers is. A BuildKit layer-cache hit can
re-ship the prior image even when Coolify reports a clean deploy, so
always confirm the served build after a deploy:

```sh
# Asserts prod + demo serve 1.9.0, prints each target's buildSha,
# exits non-zero on a mismatch or timeout after a bounded retry loop.
HEALTHLOG_PROD_URL=https://healthlog.example.com \
  pnpm dlx tsx scripts/assert-deploy.ts 1.9.0
```

`HEALTHLOG_PROD_URL` is the base URL of your instance; it has no default and
is required unless you pass `--only=demo`. Pass `--only=prod` /
`--only=demo` to check a single target, or
`--attempts=N --interval=ms` to widen the retry window while a slow
pull settles.

The worker loads each job's handler module on that job's first run, so a
module the image cannot load does not stop the worker from starting. Once
it has bound its queues, the worker loads every handler a single time in
the background and reports each one that fails, normally within a minute
of start. Each failure is a `job.run.failed` event at `error` with
`reason: "handler_load_failed"` and the queue's name, and stderr also gets
`[pg-boss] [registry] preloaded N/M job handlers; failed to load: <queues>`.
If either shows up after a deploy, the image is broken for those queues,
and their jobs will fail when they run. Roll back (see Rollback above)
instead of waiting for the retries to run out:

```sh
docker compose logs --since 5m app 2>&1 | grep -E 'handler_load_failed|failed to load:'
```

## Walk the synthetic journey

The version check proves the instance serves the right build. It does not
prove a person can use it. `scripts/synthetic-journey.mjs` walks the
shortest journey that touches the whole stack — sign in, write a reading,
read it back, delete it again — against a running instance:

```sh
# Plain Node 22, no dependencies: runs from a workstation, a runner, or
# the deploy host. Warms the instance first, then asserts each leg.
BASE_URL=https://review.healthlog.dev \
SYNTHETIC_USERNAME=<probe account> \
SYNTHETIC_PASSWORD=<its password> \
EXPECTED_VERSION=v1.38.13 \
  node scripts/synthetic-journey.mjs
```

It prints one line per leg with the elapsed time and stops at the first
failure with the status and a redacted body excerpt. The warm-up hit on
each route is timed but discarded — the first request after a deploy pays
the cold-start cost and says nothing about the instance's steady state.

The same journey is available as the **Synthetic journey** workflow
(`workflow_dispatch`, inputs `base_url` and `expected_version`), which
reads the credentials from the `SYNTHETIC_USERNAME` / `SYNTHETIC_PASSWORD`
repository secrets. Nothing calls it from the deploy path; run it by hand
after a deploy until a target instance is settled.

Two preconditions on the probe account: it must be password-only, because
the password flow stops at the MFA ticket for an account with a second
factor, and the target must not be the demo instance, where every mutation
is blocked and the write leg would be red for a reason unrelated to the
deploy.

**A red result.** The leg that failed names the layer:

| Red leg     | What it means                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`   | The instance serves a different build than the tag you deployed. Check the image digest and the `pull_policy` before looking anywhere else. |
| `sign in`   | Sessions are broken, or the probe account gained a second factor. A 429 here is the login rate limit, not the deploy.                       |
| `write`     | The write path is down: database, encryption keys, or a migration that did not run.                                                         |
| `read back` | A value was written and cannot be read back — the shape this project keeps rediscovering. Roll back.                                        |
| `delete`    | The write path works and the reversible delete does not; the probe reading is still on the account and needs removing by hand.              |

Run `node scripts/synthetic-journey.mjs --self-test` to confirm the check
itself still works: it walks the journey against an in-process instance
once per leg with that leg broken, and fails if any of them comes back
green.

## Error reporting

HealthLog ships no default error-reporting target and never will: an
operator's crash reports must not leave their host because nobody told them
not to. Reporting starts only when someone types a DSN into **Admin >
Monitoring > GlitchTip**, and that card states plainly whether reports are
going anywhere and which host they go to.

For a maintainer-operated instance, set the DSN there after the first deploy —
it lives in the database, not in the environment, so it survives an image
upgrade and does not need a compose change.

The badge on that card tracks delivery, not intent. A DSN that is set and
parses is not the same fact as reports arriving: a wrong public key, a wrong
project id and a host that stopped answering all parse. So the card is green
only while a report has actually left this host inside the last fortnight,
amber while a target is set and nothing has come back from it, and it names the
reason underneath when the last attempt was refused. Press **Test** to prove
the target on demand — that send is recorded like any other, so the badge
answers immediately.

## Verify the image signature

Every release image (the multi-arch manifest **index**, covering both
`amd64` and `arm64`) is signed keyless via Sigstore in the
`docker-publish.yml` merge job: GitHub's OIDC token is exchanged for a
short-lived Fulcio certificate bound to the workflow identity, and the
signature lands in the Rekor transparency log. There is no long-lived
signing key to leak or rotate.

Verify before (or after) a deploy with [cosign](https://docs.sigstore.dev/cosign/system_config/installation/):

```sh
cosign verify \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp 'https://github.com/MBombeck/HealthLog/\.github/workflows/docker-publish\.yml@refs/tags/v.*' \
  ghcr.io/mbombeck/healthlog:1.16.4
```

A passing verification proves the image was built by this repository's
release workflow on a `v*` tag — not by anyone who merely obtained push
access to the GHCR package.

From v1.49.0 on, the GitHub release carries the same facts as files you
can check without asking the registry; see
[Verify a release from its assets](#verify-a-release-from-its-assets).
From v1.49.1 on, the index also carries signed SLSA Build L3 provenance;
see [Verify the image provenance](#verify-the-image-provenance).

### Prefer digest-pinned deploys

Tags (`:latest`, `:1.16.4`) are mutable aliases: a registry-side
compromise or an accidental re-push can repoint them. The digest is the
image's only immutable identity, and it is what the signature actually
covers. For any deploy where supply-chain integrity matters more than
convenience:

The compose file carries the hook for this: the `app` service image is
`ghcr.io/mbombeck/healthlog${HEALTHLOG_IMAGE_REF:-:latest}`. Unset, the
day-to-day `:latest` + `pull_policy: always` flow stays the documented
default for self-hosters. Set `HEALTHLOG_IMAGE_REF` in the compose
`.env` (or the deployment platform's env vars) to switch the reference
without touching the file:

- `HEALTHLOG_IMAGE_REF=:v1.16.5` — pin to a release tag (still mutable).
- `HEALTHLOG_IMAGE_REF=@sha256:<digest>` — pin to the immutable digest.

#### Bumping a digest pin by hand

A digest-pinned instance never follows a release on its own — an image
promote does not touch the pin, so moving it is part of shipping. The
mechanic, end to end:

1. Resolve the new release's digest from the registry (the manifest-list
   digest, which covers both architectures):

   ```sh
   docker buildx imagetools inspect ghcr.io/mbombeck/healthlog:v1.37.20 \
     | grep -m1 Digest
   ```

2. Set `HEALTHLOG_IMAGE_REF=@sha256:<that digest>` where the compose
   environment lives — the `.env` next to the compose file, or the
   deployment platform's env vars for the app service.

3. Deploy as usual.

4. Verify `/api/version` on the target — and verify it **three times a
   few seconds apart**, not once: during the container swap a single
   probe can be answered by the outgoing container (or a cache) and read
   as success while the old release keeps running. Three stable answers
   reporting the shipped `version` + `buildSha` are the signal; a deploy
   that finishes suspiciously fast (under ~30 s) is a warning that
   nothing was actually pulled.

> **A pin is sticky, and a stale pin is silent.** Once set, every later deploy
> ships that reference until someone changes it. The deploy still reports
> success, the tag still builds, the image still publishes, and the running
> instance stays on the old release. If you pin, bumping the pin is part of
> shipping, not an afterthought. If you would rather not carry that step, leave
> the variable unset: `docker-publish.yml` rotates `:latest` on every release tag
> without a pre-release suffix (at most weekly, see the release calendar), so the git tag stays the single place a version is
> declared.
>
> Two checks after any deploy, because the first alone can be served from a
> cache: `/api/version` must report the version and commit you shipped, and the
> running container's image must be the one you expect
> (`docker inspect <container> --format '{{.Config.Image}}'`). A deploy that
> finishes suspiciously fast is a signal rather than good news. Also watch for a
> DUPLICATE `HEALTHLOG_IMAGE_REF` entry: Coolify accepts two rows with the same
> key without warning, and which one wins is not defined.

### Promote a release to a pinned digest

`scripts/promote-digest.ts` automates the whole promotion after
`docker-publish.yml` has pushed a tag:

```sh
pnpm dlx tsx scripts/promote-digest.ts v1.16.5
```

It resolves the multi-arch index digest from the GHCR registry API
(anonymous pull token, no docker daemon), verifies the keyless cosign
signature against the workflow identity (fails closed — no cosign, no
promotion), and prints the resulting `HEALTHLOG_IMAGE_REF=@sha256:…`
value.

For a Coolify-managed deployment it can also apply the pin. Two facts
about Coolify shape the mechanism (verified against the Coolify
OpenAPI spec and a live instance):

- For a git-based "Docker Compose" application, Coolify re-reads the
  compose file from the repository checkout on every deploy.
  `docker_compose_raw` is its stored copy of that file, and the
  application-update API (`PATCH /api/v1/applications/{uuid}`) does not
  accept the field — editing the stored compose is neither possible
  via API nor durable.
- Application **env vars** are durable, exposed via the documented
  `/api/v1/applications/{uuid}/envs` endpoints, and interpolated into
  the compose at deploy time.

So the pin travels as the `HEALTHLOG_IMAGE_REF` env var. With
`COOLIFY_API_TOKEN`, `COOLIFY_API_URL` and `COOLIFY_APP_UUID` in the
environment the script creates/updates the var itself (add
`PROMOTE_DEPLOY=1` to also trigger the redeploy); without a token it
prints the equivalent curl commands:

```sh
curl -sS -X PATCH "https://<coolify-host>/api/v1/applications/<app-uuid>/envs" \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{"key":"HEALTHLOG_IMAGE_REF","value":"@sha256:<digest>"}'

curl -sS "https://<coolify-host>/api/v1/deploy?uuid=<app-uuid>" \
  -H "Authorization: Bearer <token>"
```

After the deploy settles, confirm `/api/version` reports the released
`version` + `buildSha` on every target (see above).

**Rollback:** re-run the script with the previous tag (or PATCH the env
var back to the previous digest / to empty for `:latest`) and redeploy.
Digest pinning trades the automatic `:latest` pickup for determinism —
a pinned instance only moves when the var moves, so the promotion step
becomes part of the release routine, not an optional extra.

Digest pinning is the recommended hardening for operators with a
threat model that includes the registry; `:latest` remains the
low-friction default.

## The GitHub release

From v1.49.0 on, the tag build attaches three files to the GitHub release
for the tag (the jobs `release-manifest`, `release-provenance` and
`release-assets` in `docker-publish.yml`):

| File                                  | What it is                                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `healthlog-<tag>-image.txt`           | the image refs: both release tags pinned to the index digest, and the `linux/amd64` and `linux/arm64` digests |
| `healthlog-<tag>-image.sigstore.json` | keyless cosign bundle for that file, signed by `docker-publish.yml` at the tag                                |
| `healthlog-<tag>.intoto.jsonl`        | SLSA v1 provenance for that file, signed by the SLSA generator (`generator_generic_slsa3.yml`)                |

The files are written after the image index is signed and the published
image has passed `post-publish-verify.yml`, so a release whose image
failed verification gets no assets.

### Publishing the release

The build runs before the notes exist. If no release exists for the tag
when the assets are ready, the workflow creates one as a **draft** with
the tag as its title and no notes, and attaches the files. It never
publishes a release and never edits one.

After the deploy, the maintainer therefore edits that draft instead of
creating a release:

```sh
gh release edit v1.49.0 --notes-file notes.md --draft=false --latest
```

Do not run `gh release create` for the tag once the draft exists: GitHub
allows a draft next to a release with the same tag, and the files would sit
on the draft nobody publishes. A release created by hand before the build
finishes is fine: the workflow attaches the files to it (`--clobber`, so a
re-run replaces them). A draft is invisible to the public releases API, so
the update badge on self-hosted instances (`/releases/latest`) moves only
when the draft is published.

### Verify a release from its assets

Download the three files of a release (here v1.49.0) and check each link:
the manifest was signed by this repository's release workflow at that tag,
the provenance says the same workflow run produced it, and the image the
manifest names carries the release signature.

```sh
TAG=v1.49.0
gh release download "$TAG" --repo MBombeck/HealthLog \
  --pattern "healthlog-$TAG-image.txt" \
  --pattern "healthlog-$TAG-image.sigstore.json" \
  --pattern "healthlog-$TAG.intoto.jsonl"

# 1. The manifest is signed by docker-publish.yml at the tag.
cosign verify-blob \
  --bundle "healthlog-$TAG-image.sigstore.json" \
  --certificate-identity "https://github.com/MBombeck/HealthLog/.github/workflows/docker-publish.yml@refs/tags/$TAG" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  "healthlog-$TAG-image.txt"

# 2. Its SLSA provenance names this repository and tag.
slsa-verifier verify-artifact "healthlog-$TAG-image.txt" \
  --provenance-path "healthlog-$TAG.intoto.jsonl" \
  --source-uri github.com/MBombeck/HealthLog \
  --source-tag "$TAG"

# 3. The image index it names carries the release signature.
IMAGE="$(awk '$2 == "index" { print $1; exit }' "healthlog-$TAG-image.txt")"
cosign verify \
  --certificate-identity-regexp '^https://github\.com/MBombeck/HealthLog/\.github/workflows/docker-publish\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  "$IMAGE"
```

`$IMAGE` is `ghcr.io/mbombeck/healthlog:<tag>@sha256:<index>`: pull that
reference (or set `HEALTHLOG_IMAGE_REF=@sha256:<index>`) and you run
exactly the image the release describes. Releases before v1.49.0 have no
assets; their image signature is checked with `cosign verify` alone, as
above.

### Verify the image provenance

From v1.49.1 on, the image index itself carries SLSA v1 build provenance
at Build L3. The reusable workflow `image-provenance.yml` signs it with
`actions/attest-build-provenance`, so the signing certificate names that
file, not `docker-publish.yml`. The build jobs, which run the Dockerfile,
hold no OIDC token, and a tag build neither reads nor writes the shared
build cache. The attestation is stored in the repository's attestations
and, as a Sigstore bundle, in the registry next to the index.

Check it with the GitHub CLI or with cosign 3. The repository name is
case-sensitive in both: `MBombeck/HealthLog`.

```sh
TAG=v1.49.1
DIGEST=sha256:<index>   # from healthlog-$TAG-image.txt or `imagetools inspect`

# From the attestations API (add --bundle-from-oci to read the registry copy).
gh attestation verify "oci://ghcr.io/mbombeck/healthlog@$DIGEST" \
  --owner MBombeck \
  --signer-workflow MBombeck/HealthLog/.github/workflows/image-provenance.yml \
  --source-ref "refs/tags/$TAG"

# From the registry.
cosign verify-attestation "ghcr.io/mbombeck/healthlog@$DIGEST" \
  --type slsaprovenance1 \
  --certificate-identity-regexp '^https://github\.com/MBombeck/HealthLog/\.github/workflows/image-provenance\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository MBombeck/HealthLog > /dev/null
```

The `image-provenance` job runs the `gh` check itself right after signing,
from both sources, and fails the run if either does not verify.

The provenance names the index digest, the identity the release signs and
lists in its manifest; the `amd64` and `arm64` manifests are pinned by
digest inside that index. Verify the index, not a platform digest: `gh` and
cosign find no attestation for the platform manifests.

BuildKit's own provenance (`mode=max`) and SBOM still travel inside the
index as unsigned attestation manifests
(`docker buildx imagetools inspect ghcr.io/mbombeck/healthlog:<tag> --format '{{ json .Provenance }}'`).
They describe the build in detail but prove nothing on their own; the
signed statement above is the one to check. Releases up to v1.49.0 carry
only the unsigned BuildKit provenance (`mode=min`) on the image; their
signed provenance is the release-manifest file above.

## Deploy-status webhook: replay protection

`POST /api/internal/deploy-webhook` accepts two kinds of request.

- **Secret header.** `X-Deploy-Webhook-Secret` carries the shared secret.
  This is what Coolify's stock notification sender can do. It does not
  protect against a replay: anyone who captures one request holds the
  secret and can send any request they like. An `X-Deploy-Webhook-Timestamp`
  beside it is still checked (a stale or unparseable one is refused with
  `401 {"status":"stale"}`), but it is covered by nothing, so treat it as a
  staleness hint. Versions before 1.46 described it as replay protection.
- **Signature.** `X-Deploy-Webhook-Signature: sha256=<hex>` is the
  HMAC-SHA256, under `DEPLOY_WEBHOOK_SECRET`, of the
  `X-Deploy-Webhook-Timestamp` value, a dot, and the exact request body. The
  timestamp (unix seconds, unix milliseconds or ISO-8601) must lie within
  **5 minutes** of server time. A signed request sends no secret, and a
  captured one is useless once the window has passed.

Two settings tighten this:

- `DEPLOY_WEBHOOK_REQUIRE_TIMESTAMP=true` requires a fresh
  `X-Deploy-Webhook-Timestamp` on a request that uses the secret header; one
  without it is refused with `401 {"status":"stale"}`. This is what the
  setting has always meant. It keeps an old capture out, but not someone who
  saw the secret and sends a new request with a new timestamp.
- `DEPLOY_WEBHOOK_REQUIRE_SIGNATURE=true` accepts signed requests only; the
  secret header alone is refused with 401. This is the one that stops a
  replay. Use it when the sender, or a small relay in front of the app, can
  sign:

```sh
TS=$(date +%s)
BODY='{"status":"success"}'
SIG=$(printf '%s.%s' "$TS" "$BODY" \
  | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.*= //')
curl -X POST https://<host>/api/internal/deploy-webhook \
  -H "X-Deploy-Webhook-Timestamp: $TS" \
  -H "X-Deploy-Webhook-Signature: sha256=$SIG" \
  -H "Content-Type: application/json" \
  -d "$BODY"
```

Both may be set; a signed request satisfies both. An operator who set the
timestamp flag before 1.46 keeps exactly the behaviour they had.
