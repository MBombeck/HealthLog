# GeoLite2 databases

`GeoLite2-City.mmdb` and `GeoLite2-ASN.mmdb` are downloaded at build
time by `scripts/fetch-geolite2.sh` and copied into the Docker image
at `/opt/geolite2/`. The runtime resolver in `src/lib/geo.ts` reads
them via `mmdb-lib`.

Run before `docker build`:

```
MAXMIND_LICENSE_KEY=xxxx ./scripts/fetch-geolite2.sh
```

Without the key the script exits cleanly and the image builds without
the databases — the resolver falls back to the `ipwho.is` online
provider (the v1.4.26 behaviour).

This product includes GeoLite2 data created by MaxMind, available from
<https://www.maxmind.com>. The databases are licensed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

## IP2Location LITE

Without a MaxMind account, the same script can fetch the IP2Location
LITE DB11 (city) and ASN LITE MMDB files, which need no licence key:

```
GEO_DB_PROVIDER=ip2location ./scripts/fetch-geolite2.sh
```

They land here as `IP2LOCATION-LITE-DB11.MMDB` and
`IP2LOCATION-LITE-ASN.MMDB` and are copied to `/opt/geolite2/` like
the GeoLite2 files. The resolver uses them when no GeoLite2-City
database is present. You can also mount your own copy and point
`GEOLITE2_DIR` at it.

This site or product includes IP2Location LITE data available from
<https://www.ip2location.com>. IP2Location LITE is licensed under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
