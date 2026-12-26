/**
 * Where a relayed reading came from, beyond its source.
 *
 * Apple Health and Health Connect are relays: the reading was taken by some
 * device and written by some app. Both keep that in the same two columns.
 * `deviceType` is the device class the source picker ranks by.
 * `externalSourceVersion` is the origin as the relay names it:
 *
 *   - Apple Health: the `HKSourceRevision.productType` (`Watch7,1`).
 *   - Health Connect: `<package>|<device>`, the writing app's package
 *     (`metadata.dataOrigin.packageName`) and the device's manufacturer and
 *     model (`metadata.device`), either side possibly empty.
 *
 * This module builds the Health Connect value and reads both back for
 * display. It has no server imports, so the list can use it in the browser.
 */

/** The column's ceiling, the one the Apple Health batch already enforces. */
export const READING_ORIGIN_MAX_LENGTH = 120;

const SEPARATOR = "|";

/** Apps a person is likely to recognise by name rather than by package. */
const HEALTH_CONNECT_APP_NAMES: ReadonlyMap<string, string> = new Map([
  ["com.sec.android.app.shealth", "Samsung Health"],
  ["com.samsung.android.wear.shealth", "Samsung Health"],
  ["com.google.android.apps.fitness", "Google Fit"],
  ["com.google.android.apps.healthdata", "Health Connect"],
  ["com.fitbit.FitbitMobile", "Fitbit"],
  ["com.withings.wiscale2", "Withings"],
  ["com.garmin.android.apps.connectmobile", "Garmin Connect"],
  ["com.strava", "Strava"],
  ["com.xiaomi.wearable", "Mi Fitness"],
  ["com.huami.watch.hmwatchmanager", "Zepp"],
  ["com.huawei.health", "Huawei Health"],
  ["com.ouraring.oura", "Oura"],
  ["com.polar.polarflow", "Polar Flow"],
  ["com.whoop.android", "WHOOP"],
  ["com.myfitnesspal.android", "MyFitnessPal"],
  ["com.cronometer.android", "Cronometer"],
  ["com.sbs.diet", "MacroFactor"],
  ["com.yazio.android", "Yazio"],
  ["com.fatsecret.android", "fatsecret"],
  ["com.fitnow.loseit", "Lose It!"],
  ["com.sillens.shapeupclub", "Lifesum"],
  ["com.urbandroid.sleep", "Sleep as Android"],
  ["com.omronhealthcare.omronconnect", "OMRON connect"],
  ["nl.appyhapps.healthsync", "Health Sync"],
  ["com.runtastic.android", "adidas Running"],
  ["com.nike.plusgps", "Nike Run Club"],
  ["com.wahoofitness.fitness", "Wahoo"],
]);

function clean(value: string | null | undefined): string {
  // The separator never appears inside a part, so the value splits one way.
  return (value ?? "").replaceAll(SEPARATOR, " ").replace(/\s+/g, " ").trim();
}

/** Manufacturer and model as one name, without saying the maker twice. */
function deviceName(manufacturer: string, model: string): string {
  if (manufacturer === "") return model;
  if (model === "") return manufacturer;
  return model.toLowerCase().startsWith(manufacturer.toLowerCase())
    ? model
    : `${manufacturer} ${model}`;
}

/**
 * The stored origin of a Health Connect record, or null when the record
 * names neither an app nor a device.
 */
export function buildHealthConnectOrigin(input: {
  package?: string | null;
  manufacturer?: string | null;
  model?: string | null;
}): string | null {
  const pkg = clean(input.package);
  const device = deviceName(clean(input.manufacturer), clean(input.model));
  if (pkg === "" && device === "") return null;
  // The package is the part that identifies; a long device name gives way.
  const head = pkg.slice(0, READING_ORIGIN_MAX_LENGTH - 1);
  const room = READING_ORIGIN_MAX_LENGTH - head.length - SEPARATOR.length;
  return `${head}${SEPARATOR}${device.slice(0, Math.max(0, room)).trim()}`;
}

/** The two parts of a stored Health Connect origin, or null for another shape. */
function splitHealthConnectOrigin(
  value: string,
): { pkg: string; device: string } | null {
  const at = value.indexOf(SEPARATOR);
  if (at < 0) return null;
  return { pkg: value.slice(0, at).trim(), device: value.slice(at + 1).trim() };
}

/**
 * What a stored Health Connect origin becomes when its record arrives again
 * carrying `incoming`, or null to leave the row as it is. An origin is only
 * ever completed: a row without one takes it whole, and a row that names the
 * app but not the device (written by an app build that sent no device) takes
 * the device. A part already known is never replaced, so a record naming
 * another app, or a shorter origin from an older build, changes nothing.
 */
export function completedHealthConnectOrigin(
  stored: string | null | undefined,
  incoming: string | null | undefined,
): string | null {
  if (!incoming) return null;
  if (stored === null || stored === undefined) return incoming;
  if (stored === incoming) return null;
  const was = splitHealthConnectOrigin(stored);
  const now = splitHealthConnectOrigin(incoming);
  if (!was || !now) return null;
  const kept = (before: string, after: string) =>
    before === "" || before === after;
  return kept(was.pkg, now.pkg) && kept(was.device, now.device)
    ? incoming
    : null;
}

/** What a row can say about its origin; either part may be missing. */
export interface ReadingOrigin {
  app: string | null;
  device: string | null;
}

function appleDevice(productType: string): string | null {
  if (/^Watch\d/.test(productType)) return "Apple Watch";
  if (/^iPhone\d/.test(productType)) return "iPhone";
  if (/^iPad\d/.test(productType)) return "iPad";
  return null;
}

/**
 * The origin of a row for display, or null when the row carries none. Only
 * the two relays have one; every other source is its own origin.
 */
export function describeReadingOrigin(
  source: string,
  externalSourceVersion: string | null | undefined,
): ReadingOrigin | null {
  const raw = externalSourceVersion?.trim();
  if (!raw) return null;
  if (source === "APPLE_HEALTH") {
    const device = appleDevice(raw);
    return device ? { app: null, device } : null;
  }
  if (source !== "HEALTH_CONNECT") return null;
  const at = raw.indexOf(SEPARATOR);
  if (at < 0) return null;
  const pkg = raw.slice(0, at).trim();
  const device = raw.slice(at + 1).trim();
  const app = pkg === "" ? null : (HEALTH_CONNECT_APP_NAMES.get(pkg) ?? pkg);
  if (app === null && device === "") return null;
  return { app, device: device === "" ? null : device };
}

/** The origin on one line: "Samsung Health · Galaxy Watch6". */
export function formatReadingOrigin(
  source: string,
  externalSourceVersion: string | null | undefined,
): string | null {
  const origin = describeReadingOrigin(source, externalSourceVersion);
  if (!origin) return null;
  return [origin.app, origin.device].filter(Boolean).join(" · ");
}
