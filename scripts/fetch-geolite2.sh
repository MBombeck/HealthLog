#!/usr/bin/env bash
# v1.4.27 B3 — GeoLite2-City + GeoLite2-ASN download helper.
#
# The MMDB files are too large (~80 MB combined) to vendor in git.
# Instead, an operator runs this script before `docker build` so the
# files land at `assets/geolite2/` where the Dockerfile picks them up
# and copies them into `/opt/geolite2/` inside the image.
#
# The MaxMind GeoLite2 databases require a free MaxMind account and
# a licence key. The key is taken from the `MAXMIND_LICENSE_KEY`
# environment variable. Without the key, the script writes an `.empty`
# marker into the output directory and exits 0 — the Docker image
# still builds (the COPY in `Dockerfile` has a non-empty source) and
# the runtime resolver in `src/lib/geo.ts` detects the marker, falls
# back to the online `ipwho.is` provider, and emits a one-shot admin
# notification so the maintainer can wire the secret when convenient.
#
# Licence: the databases are distributed under
# Creative Commons Attribution-ShareAlike 4.0
# (https://creativecommons.org/licenses/by-sa/4.0/). The attribution
# lives in `docs/audit/v1427-summary.md` and on the `/about` page.
#
# IP2Location LITE is a second, keyless source for the same offline tier.
# Set GEO_DB_PROVIDER=ip2location and the script downloads the IP2Location
# LITE DB11 (city) and ASN LITE MMDB archives instead, from
# https://download.ip2location.com/lite/, which needs no account or licence
# key. Both files use the GeoLite2-City and GeoLite2-ASN MMDB layouts, so
# the resolver in src/lib/geo.ts reads them from the same directory under
# their own names (IP2LOCATION-LITE-DB11.MMDB, IP2LOCATION-LITE-ASN.MMDB).
# Each archive is checked against the published .md5 file before it is
# unpacked. The MaxMind path above is unchanged.
#
# Usage:
#   MAXMIND_LICENSE_KEY=xxxx ./scripts/fetch-geolite2.sh
#   GEO_DB_PROVIDER=ip2location ./scripts/fetch-geolite2.sh
#
# Refresh schedule: re-run before each release. The MMDB layout is
# stable; MaxMind reissues the databases on the first Tuesday of each
# month, IP2Location LITE on the 1st and 15th.
set -euo pipefail

OUT_DIR="${GEOLITE2_OUT_DIR:-assets/geolite2}"
LICENSE_KEY="${MAXMIND_LICENSE_KEY:-}"
PROVIDER="${GEO_DB_PROVIDER:-maxmind}"

case "$PROVIDER" in
  maxmind | ip2location) ;;
  *)
    echo "fetch-geolite2: unknown GEO_DB_PROVIDER '$PROVIDER' (expected maxmind or ip2location), aborting." >&2
    exit 1
    ;;
esac

if [[ "$PROVIDER" == "ip2location" ]]; then
  IP2LOCATION_LITE_BASE="${IP2LOCATION_LITE_BASE_URL:-https://download.ip2location.com/lite/ip2location}"

  if ! command -v unzip >/dev/null 2>&1; then
    echo "fetch-geolite2: unzip is required to unpack the IP2Location LITE archives, aborting." >&2
    exit 1
  fi

  mkdir -p "$OUT_DIR"
  # Same reason as the MaxMind path: a stale marker would hide the files.
  rm -f "$OUT_DIR/.empty"

  # fetch_ip2location_lite <folder> <archive basename> <MMDB name in archive> <output name>
  fetch_ip2location_lite() {
    local folder="$1"
    local archive="$2"
    local member="$3"
    local out_name="$4"
    local work_dir
    work_dir="$(mktemp -d -t "${member}.XXXXXX")"

    echo "fetch-geolite2: downloading $archive ..." >&2
    local curl_exit=0
    curl --silent --show-error --fail --location \
    --output "$work_dir/$archive" \
    "$IP2LOCATION_LITE_BASE/$folder/$archive" || curl_exit=$?
    if [[ "$curl_exit" -ne 0 ]]; then
      echo "fetch-geolite2: $archive download failed (curl exit $curl_exit), aborting." >&2
      rm -rf "$work_dir"
      return 1
    fi

    # The published MD5 sits next to the archive. A mismatch means a
    # truncated or altered download, so never unpack it.
    if curl --silent --show-error --fail --location \
    --output "$work_dir/$archive.md5" \
    "$IP2LOCATION_LITE_BASE/$folder/$archive.md5"; then
      local expected actual
      expected="$(awk '{print tolower($1)}' "$work_dir/$archive.md5")"
      if command -v md5sum >/dev/null 2>&1; then
        actual="$(md5sum "$work_dir/$archive" | awk '{print $1}')"
      else
        actual="$(md5 -q "$work_dir/$archive")"
      fi
      if [[ -z "$expected" || "$expected" != "$actual" ]]; then
        echo "fetch-geolite2: $archive MD5 mismatch (expected $expected, got $actual), aborting." >&2
        rm -rf "$work_dir"
        return 1
      fi
    else
      echo "fetch-geolite2: could not fetch $archive.md5, aborting." >&2
      rm -rf "$work_dir"
      return 1
    fi

    if ! unzip -q -o "$work_dir/$archive" "$member" -d "$work_dir"; then
      echo "fetch-geolite2: $member not found in $archive or extraction failed, aborting." >&2
      rm -rf "$work_dir"
      return 1
    fi
    if [[ ! -s "$work_dir/$member" ]]; then
      echo "fetch-geolite2: $member landed empty, aborting." >&2
      rm -rf "$work_dir"
      return 1
    fi
    mv "$work_dir/$member" "$OUT_DIR/$out_name"
    rm -rf "$work_dir"

    local sha
    sha="$(shasum -a 256 "$OUT_DIR/$out_name" | awk '{print $1}')"
    echo "fetch-geolite2: $out_name SHA256 $sha" >&2
  }

  fetch_ip2location_lite "db11" "IP2LOCATION-LITE-DB11.MMDB.ZIP" \
    "IP2LOCATION-LITE-DB11.MMDB" "IP2LOCATION-LITE-DB11.MMDB"
  fetch_ip2location_lite "asn" "IP2LOCATION-LITE-ASN.MMDB.ZIP" \
    "IP2LOCATION-LITE-ASN.MMDB" "IP2LOCATION-LITE-ASN.MMDB"

  for mmdb in "IP2LOCATION-LITE-DB11.MMDB" "IP2LOCATION-LITE-ASN.MMDB"; do
    if [[ ! -s "$OUT_DIR/$mmdb" ]]; then
      echo "fetch-geolite2: missing or empty after fetch: $mmdb, aborting." >&2
      exit 1
    fi
  done

  echo "fetch-geolite2: done. Files in $OUT_DIR." >&2
  echo "fetch-geolite2: IP2Location LITE is CC BY-SA 4.0. Attribution: This site or product includes IP2Location LITE data available from https://www.ip2location.com." >&2
  exit 0
fi

if [[ -z "$LICENSE_KEY" ]]; then
  echo "fetch-geolite2: MAXMIND_LICENSE_KEY is not set — skipping download." >&2
  echo "fetch-geolite2: the runtime resolver will fall back to ipwho.is." >&2
  mkdir -p "$OUT_DIR"
  touch "$OUT_DIR/.empty"
  exit 0
fi

mkdir -p "$OUT_DIR"
# Clear any stale marker from a previous keyless run so the runtime
# resolver does not mistake a freshly populated directory for the
# fallback state.
rm -f "$OUT_DIR/.empty"

fetch_edition() {
  local edition_id="$1"
  local mmdb_basename="$2"
  # Use an isolated working directory per edition so `find` and `tar`
  # never walk shared `/tmp`. Linux runners (GitHub Actions) populate
  # `/tmp` with `systemd-private-*` directories that are mode 700, and
  # `find` returns exit 1 on permission-denied — under `set -e` that
  # would kill the whole script before our fallback branches fire.
  local work_dir
  work_dir="$(mktemp -d -t "${edition_id}.XXXXXX")"
  local tmp_tarball="${work_dir}/${edition_id}.tar.gz"

  echo "fetch-geolite2: downloading $edition_id ..." >&2
  # Use --fail-with-body so curl prints the response on failure; capture
  # the exit code without aborting the script. The license key is set
  # (the no-key path returned earlier with the `.empty` marker), so any
  # non-zero exit is a real configuration problem — bubble it up so CI
  # surfaces the gap on the next release rather than letting it ship as
  # a silent no-op offline tier.
  local curl_exit=0
  curl --silent --show-error --fail-with-body --location \
    --output "$tmp_tarball" \
    "https://download.maxmind.com/app/geoip_download?edition_id=${edition_id}&license_key=${LICENSE_KEY}&suffix=tar.gz" || curl_exit=$?

  if [[ "$curl_exit" -ne 0 ]]; then
    echo "fetch-geolite2: $edition_id download failed (curl exit $curl_exit) with MAXMIND_LICENSE_KEY set — aborting." >&2
    echo "fetch-geolite2: 401 means the key is wrong or the EULA is unsigned; 403 means a throttle; 5xx means MaxMind-side. Investigate before retrying." >&2
    rm -rf "$work_dir"
    return "$curl_exit"
  fi

  # The tarball ships under a date-stamped top-level directory
  # (`GeoLite2-City_YYYYMMDD/`). Extract the MMDB into a flat layout
  # so the Dockerfile COPY uses a stable path.
  if ! tar -xzf "$tmp_tarball" -C "$work_dir"; then
    echo "fetch-geolite2: $edition_id tarball extraction failed with MAXMIND_LICENSE_KEY set — aborting." >&2
    rm -rf "$work_dir"
    return 1
  fi
  local extracted
  extracted="$(find "$work_dir" -maxdepth 2 -name "${mmdb_basename}" -print -quit 2>/dev/null)"
  if [[ -z "$extracted" ]]; then
    echo "fetch-geolite2: expected ${mmdb_basename} inside the ${edition_id} tarball but it was not found — aborting." >&2
    rm -rf "$work_dir"
    return 1
  fi
  mv "$extracted" "$OUT_DIR/$mmdb_basename"
  rm -rf "$work_dir"

  if [[ ! -s "$OUT_DIR/$mmdb_basename" ]]; then
    echo "fetch-geolite2: ${mmdb_basename} landed empty — aborting." >&2
    return 1
  fi

  local sha
  sha="$(shasum -a 256 "$OUT_DIR/$mmdb_basename" | awk '{print $1}')"
  echo "fetch-geolite2: $mmdb_basename SHA256 $sha" >&2
}

# With the license key present, both editions are required. Any failure
# from `fetch_edition` is a real configuration or upstream problem and
# must take the build down so the maintainer sees it — the v1.4.27
# silent-fallback path is reserved for the deliberate "no key" case
# handled at the top of the script.
fetch_edition "GeoLite2-City" "GeoLite2-City.mmdb"
fetch_edition "GeoLite2-ASN" "GeoLite2-ASN.mmdb"

# Belt-and-braces assertion: with the key set the script must leave
# both MMDB files behind. If we reach this point with a missing file
# something funny happened (filesystem fault, stray rm, ...); fail loud
# instead of producing a degraded image silently.
missing=()
for mmdb in "GeoLite2-City.mmdb" "GeoLite2-ASN.mmdb"; do
  if [[ ! -s "$OUT_DIR/$mmdb" ]]; then
    missing+=("$mmdb")
  fi
done
if [[ "${#missing[@]}" -gt 0 ]]; then
  echo "fetch-geolite2: missing or empty after fetch: ${missing[*]} — aborting." >&2
  exit 1
fi

echo "fetch-geolite2: done. Files in $OUT_DIR." >&2
