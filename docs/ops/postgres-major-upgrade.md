# Moving the database to a newer Postgres major

From v1.46 the compose file runs Postgres 18. Installs from v1.45 or earlier
ran 16, and a major version cannot open the data directory of an older one,
so the compose file carries a one-time step that moves the database across
on the first start after the update. Nothing needs doing by hand on a stack
that runs the project's `docker-compose.yml`.

Installs that bring their own Postgres (Unraid, an existing database server)
are not touched, and the move there is yours to schedule with the steps under
[By hand](#by-hand), within one ceiling.

## The highest server major this image supports

The image carries `pg_dump` and `pg_restore` of the newest supported major,
and a PostgreSQL client works with servers of its own major and older, never
a newer one. So **the highest server major HealthLog supports is the newest
client major in the image you run**: 19 for the current releases, with 16,
17, 18 and 19 all supported. Check it for the release you run:

```bash
docker run --rm --entrypoint pg_dump ghcr.io/mbombeck/healthlog:latest --version
```

and the server's major with `SHOW server_version;` in `psql`. Keep the server
at or below the client's major; move it past only once a HealthLog release
ships the newer client.

Older servers have a limit of their own. A newer `pg_restore` opens its
session with settings an older server does not know: from 17 on it sets
`transaction_timeout`, which Postgres 16 rejects, and the restore stops there.
So the image also carries the 16 client, and every dump and restore runs the
oldest client whose major is not below the server's: the 16 client for a
server on 16, the newest one for 17 and up. The manifest beside each dump
names the `pg_dump` that wrote it. A dump written by a newer client than the
server's major (on 16, the dumps from HealthLog 1.49.0 up to this change)
restores into a server of that newer major, not into 16; take a fresh dump
once this release runs.

Every path that runs one of the tools checks the pair first: the dump before
migrating, the nightly dump, and `db-restore`. A server newer than the client
is refused before anything is written, with one line that names both majors:

```
HealthLog: ERROR — This image's PostgreSQL client (pg_dump) is 19; your server is 20. ...
```

- **At boot, with migrations pending**, the app does not migrate without the
  dump. It says why once, waits ten minutes and then exits, so a restart
  policy does not restart it into the same error every few seconds;
  `docker stop` ends the wait. Bring the server back to the client's major
  (restore a dump into a server of that major), or migrate this once without
  a dump with `DB_BACKUP_BEFORE_MIGRATE=false`, knowing the nightly dumps
  keep failing until the two match.
- **At boot, with nothing to migrate**, the app starts and logs the same line
  as a warning.
- **The nightly dump** fails the run with that line. The recovery readiness
  check under Admin, Backups calls it failing from the first run, and every
  admin gets it as a backup alert on the channels they enabled.
- **`db-restore`** refuses before `pg_restore` runs. Restore into a server of
  the client's major or older.

## What happens on the first start

`db-upgrade` is a short-lived container next to `db`. It starts after the new
Postgres 18 database is up and before the app, and it exits in a second when
there is nothing to move. When the old `pgdata` volume holds a Postgres 16
database and the new one is empty, it:

1. checks that the database service runs Postgres 18, and that there is room
   on the disk for a second copy and for the dump the app takes before its
   first migration;
2. starts Postgres 16 inside its own container on the old volume, reachable
   only from inside that container;
3. streams a dump into Postgres 18 in a single transaction;
4. compares the row count of every table between the two;
5. gathers the planner statistics, which a restore does not carry;
6. stops Postgres 16 and leaves a marker file on the old volume.

The app starts once that succeeded, applies the release's migrations and
serves as before. On a typical personal record the whole move takes seconds;
a database of a few gigabytes takes a few minutes. Watch it with
`docker compose logs -f db-upgrade`.

If any step fails, the new database stays empty, the app does not start, and
the log says what happened. A move cut short by a restart or a full disk is
run again from scratch on the next `docker compose up -d`.

The old `pgdata` volume keeps the database as it was. Postgres 16 runs on it
during the move, so it writes a checkpoint there (and recovers first after an
unclean stop), and the marker file is added; no data in it changes. That is
the way back.

## Going back

Stop the stack, point the two lines of the `db` service back at Postgres 16
and the old volume, and start it with the v1.45 image:

```yaml
db:
  image: postgres:16.16-alpine
  volumes:
    - pgdata:/var/lib/postgresql/data
```

```bash
docker compose down
HEALTHLOG_IMAGE_REF=:v1.45.0 docker compose up -d
```

Anything written after the move lives only in the Postgres 18 volume.
`db-upgrade` can stay in the file: it sees that the database service runs
Postgres 16 and leaves that volume alone. This also holds after a move that
stopped half-way.

## Updating again after going back

If you used Postgres 16 again after going back, the Postgres 18 volume holds
the state of the day of the move, not what you wrote since. `db-upgrade`
notices that the old database changed after the move and refuses to start on
the old copy. To move the current 16 database, remove the old copy and the
marker, then start again:

```bash
docker compose down
docker volume rm <project>_postgres-data
docker compose run --rm --entrypoint rm db-upgrade \
  /var/lib/postgresql/data/HEALTHLOG_MOVED_TO_POSTGRES_18
docker compose up -d
```

`docker volume ls` shows the volume's full name. Removing it deletes what was
written on Postgres 18 before you went back; take a dump of it first if any
of that matters.

## Afterwards

Keep the old volume until the new database has run for a while, then remove
it. It is a complete copy of the database as it stood before the move, and
nothing that happens afterwards reaches it: an account deleted, a document
purged from the trash, or a key rotated after a leak is still there in the
old volume, and so is everything else for anyone who can read the host's
Docker volumes. Removing it is part of the move, not optional tidying.
`docker volume ls` shows its full name, prefixed with the compose project:

```bash
docker volume rm <project>_pgdata
```

`db-upgrade` then finds nothing to move. A later release drops the service
and the `pgdata` line.

## Starting over

When the move has run and the Postgres 18 volume is empty again (deleted by
hand, say), `db-upgrade` refuses to import the old state a second time, since
that would quietly bring back the database as it was on the day of the move.
To do exactly that on purpose, remove the marker and start again:

```bash
docker compose run --rm --entrypoint rm db-upgrade \
  /var/lib/postgresql/data/HEALTHLOG_MOVED_TO_POSTGRES_18
docker compose up -d
```

## By hand

For a Postgres you run yourself, or a compose file you have changed so much
that the step does not fit, the move is a dump and a restore. Take the
encryption key's copy out of its safe place first: the dump is unreadable
without it, and this is the moment you would find out.

```bash
# 1. Stop the app so nothing writes while the dump runs (and app-worker, if
#    you run the worker role in its own container).
docker compose stop app

# 2. Dump the database in Postgres' custom format.
docker compose exec -T db pg_dump -U healthlog -Fc healthlog \
  > healthlog-pg16-$(date +%F).dump

# 3. Stop the old database. Its volume stays untouched.
docker compose stop db
```

4. Point the `db` service at Postgres 18 and a fresh volume. From 18 on, the
   image keeps its data under `/var/lib/postgresql/18/docker` and expects the
   volume mounted one level up, at `/var/lib/postgresql`; mounted at
   `.../data` it refuses to start with "there appears to be PostgreSQL data
   in: /var/lib/postgresql/data".

```bash
# 5. Start the new database and restore the dump into it.
docker compose up -d db
docker compose exec -T db pg_restore -U healthlog -d healthlog --no-owner \
  < healthlog-pg16-<date>.dump

# 6. Gather the planner statistics. A restore brings the rows but not the
#    statistics, and until autovacuum gets round to every table the planner
#    guesses at their sizes, which can turn a sub-second page into one that
#    takes many seconds.
docker compose exec -T db vacuumdb -U healthlog -d healthlog --analyze-in-stages

# 7. Start the app and confirm it.
docker compose up -d app
curl -s http://localhost:3000/api/version
```

The start log should say there are no pending migrations beyond the release's
own: the dump carried the migration history with it.

If you had run `CREATE EXTENSION pg_stat_statements;` for
[query statistics](query-statistics.md), the dump carries it and the compose
`command:` still loads the library, so nothing needs doing there.

`pg_upgrade --link` is faster on a very large database, but it needs both
majors' binaries in one container; for a personal health record the dump is
seconds to minutes and has nothing to set up.
