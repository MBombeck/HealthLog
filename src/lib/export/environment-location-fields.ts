/**
 * How a sealed coarse location rides a backup file and comes back from one,
 * shared by the environment sections (the readings, the periods, the saved
 * homes and their days): readable in a portable file, sealed in a
 * disaster-recovery file, and sealed again under this host's key on the way
 * in when the file carried it readable.
 */
import { Buffer } from "node:buffer";

import {
  openLocation,
  readLocation,
  sealLocation,
} from "@/lib/environment/location-cipher";

/** A sealed column as it rides a disaster-recovery file. */
export function toBase64(bytes: Uint8Array | null): string | null {
  return bytes && bytes.byteLength > 0
    ? Buffer.from(bytes).toString("base64")
    : null;
}

/**
 * The location fields of one entry: opened and readable for a portable file;
 * the sealed value for a disaster-recovery file, whose readable fields stay
 * null (the database holds no readable copy since v1.43).
 */
export function locationFields(
  sealed: Uint8Array | null,
  disasterRecovery: boolean,
): {
  lat: number | null;
  lon: number | null;
  label: string | null;
  locationEncrypted?: string | null;
} {
  if (disasterRecovery) {
    return {
      lat: null,
      lon: null,
      label: null,
      locationEncrypted: toBase64(sealed),
    };
  }
  return readLocation(sealed) ?? { lat: null, lon: null, label: null };
}

/**
 * The sealed location a restored row is written with: the file's sealed
 * value as it came, or the file's readable location sealed under this host's
 * key (rounded to the privacy floor first, so a file written before v1.39.4
 * with two decimals comes back coarse). Null when the file carries neither.
 *
 * A sealed value is opened once to check it. One this host cannot open is
 * still written as it came, and its path is added to `unopened` so the
 * restore report names it. Writing it without a location would be worse: a
 * period without a location reads as no period at all, and the next refresh
 * would rewrite those days with the weather at home. Kept sealed, the
 * refresh skips them (`fetchAndStoreEnvironment` fails closed), and the
 * location comes back once the missing key is added.
 */
export function restoredLocation(
  entry: {
    locationEncrypted?: string | null;
    lat: number | null;
    lon: number | null;
    label: string | null;
  },
  path: string,
  unopened: string[],
): Uint8Array<ArrayBuffer> | null {
  if (typeof entry.locationEncrypted === "string") {
    const buffer = Buffer.from(entry.locationEncrypted, "base64");
    if (buffer.byteLength > 0) {
      const bytes = new Uint8Array(new ArrayBuffer(buffer.byteLength));
      bytes.set(buffer);
      try {
        openLocation(bytes);
      } catch {
        unopened.push(path);
      }
      return bytes;
    }
  }
  if (entry.lat == null || entry.lon == null || entry.label == null) {
    return null;
  }
  return sealLocation({ lat: entry.lat, lon: entry.lon, label: entry.label });
}
