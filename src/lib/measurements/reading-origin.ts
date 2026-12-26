/**
 * Where a relayed reading came from, beyond its source.
 *
 * Apple Health and Health Connect are relays: the reading was taken by some
 * device and written by some app. Both keep that in the same two columns.
 * `deviceType` is the device class the source picker ranks by.
 * `externalSourceVersion` is the origin as the relay names it:
 *
 *   - Health Connect: `<package>|<device>`, the writing app's package
 *     (`metadata.dataOrigin.packageName`) and the device's manufacturer and
 *     model (`metadata.device`), either side possibly empty.
 *   - Apple Health: the same shape since v1.51, `<bundle id>|<device>`. A row
 *     written before, or by an app that sends no origin, holds only the
 *     `HKSourceRevision.productType` (`Watch7,1`), and one an export import
 *     wrote the exporting app's version (`17.4`).
 *
 * This module builds the values and reads them back for display. It has no
 * server imports, so the list can use it in the browser.
 */

/** The column's ceiling, the one the Apple Health batch already enforces. */
export const READING_ORIGIN_MAX_LENGTH = 120;

const SEPARATOR = "|";

/** Apps a person is likely to recognise by name rather than by package. */
const APP_NAMES: ReadonlyMap<string, string> = new Map([
  // Android packages.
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
  // iOS bundle ids, each read from its App Store entry on 2026-12-24. Oura,
  // Fitbit and OMRON connect use one id on both platforms.
  ["com.withings.wiScaleNG", "Withings"],
  ["com.garmin.connect.mobile", "Garmin Connect"],
  ["com.whoop.iphone", "WHOOP"],
  ["fi.polar.polarflow", "Polar Flow"],
  ["com.lifescan.reveal", "OneTouch Reveal"],
  ["com.ascensia.contour.us", "Contour"],
  ["com.mysugr.companion.mySugr", "mySugr"],
  ["com.strava.stravaride", "Strava"],
  ["com.myfitnesspal.mfp", "MyFitnessPal"],
  ["com.tantsissa.AutoSleep", "AutoSleep"],
]);

function clean(value: string | null | undefined): string {
  // The separator never appears inside a part, so the value splits one way.
  // Control characters go: the names are other apps' text, and PostgreSQL
  // stores no NUL.
  return (value ?? "")
    .replaceAll(SEPARATOR, " ")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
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

/** The app a stored origin names, or null for another shape. */
export function originApp(value: string | null | undefined): string | null {
  return (value && splitHealthConnectOrigin(value)?.pkg) || null;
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

/** Apple's own source; a device id may follow (`com.apple.health.<UUID>`). */
const APPLE_HEALTH_SOURCE = /^com\.apple\.health(\.|$)/i;
const APPLE_HEALTH_BUNDLE = "com.apple.health";

/** The device family of a product type (`Watch7,1`), or null. */
function appleDevice(productType: string): string | null {
  if (/^Watch\d/.test(productType)) return "Apple Watch";
  if (/^iPhone\d/.test(productType)) return "iPhone";
  if (/^iPad\d/.test(productType)) return "iPad";
  return null;
}

/** A phone or tablet only carried the reading; a watch took it. */
function isCarrier(device: string): boolean {
  return /^(iPhone|iPad)\d/.test(device);
}

function isAppleHardware(manufacturer: string, model: string): boolean {
  return manufacturer === ""
    ? /^(watch|iphone|ipad|ipod)/i.test(model)
    : /^apple\b/i.test(manufacturer);
}

/**
 * The stored origin of an Apple Health sample, in the Health Connect shape:
 * the app's bundle id and the device. A device of another maker is named by
 * maker and model; for Apple's own the product type (`Watch7,1`) says more
 * than the model (`Watch`). The id behind Apple's own source names one
 * person's device and is dropped. A sample without any origin field keeps
 * the bare product type, as an app that sends none always stored it.
 */
export function buildAppleHealthOrigin(input: {
  bundleId?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  productType?: string | null;
}): string | null {
  const bundleId = clean(input.bundleId);
  const manufacturer = clean(input.manufacturer);
  const model = clean(input.model);
  const productType = clean(input.productType);
  if (bundleId === "" && manufacturer === "" && model === "") {
    return productType || null;
  }
  const byProductType =
    productType !== "" &&
    ((manufacturer === "" && model === "") ||
      isAppleHardware(manufacturer, model));
  return buildHealthConnectOrigin({
    package: APPLE_HEALTH_SOURCE.test(bundleId)
      ? APPLE_HEALTH_BUNDLE
      : bundleId,
    ...(byProductType ? { model: productType } : { manufacturer, model }),
  });
}

/**
 * What a stored Apple Health origin becomes when its sample arrives again
 * carrying `incoming`, or null to leave the row as it is: the Health Connect
 * rule (`completedHealthConnectOrigin`), plus the values stored before the
 * origin existed. A phone, a tablet or an export's app version is no device
 * that took the reading, so the origin replaces it; a watch is, so only an
 * origin naming that watch does.
 */
export function completedAppleHealthOrigin(
  stored: string | null | undefined,
  incoming: string | null | undefined,
): string | null {
  const now = incoming ? splitHealthConnectOrigin(incoming) : null;
  if (!now) return null;
  if (!stored || stored.includes(SEPARATOR)) {
    return completedHealthConnectOrigin(stored || null, incoming);
  }
  return !appleDevice(stored) || isCarrier(stored) || now.device === stored
    ? incoming!
    : null;
}

/**
 * What an Apple Health row keeps when a writer overwrites it with
 * `incoming` (an export import, the reconciler): the completed origin, else
 * the stored one while it names something, else the incoming value. An
 * export carries the writing app's version, which would erase an origin.
 */
export function keptAppleHealthOrigin(
  stored: string | null | undefined,
  incoming: string | null | undefined,
): string | null {
  const completed = completedAppleHealthOrigin(stored, incoming);
  if (completed !== null) return completed;
  if (stored && (stored.includes(SEPARATOR) || appleDevice(stored))) {
    return stored;
  }
  return incoming ?? null;
}

/** What a row can say about its origin; either part may be missing. */
export interface ReadingOrigin {
  app: string | null;
  device: string | null;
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
  if (source !== "APPLE_HEALTH" && source !== "HEALTH_CONNECT") return null;
  const origin = splitHealthConnectOrigin(raw);
  if (!origin) {
    const device = source === "APPLE_HEALTH" ? appleDevice(raw) : null;
    return device ? { app: null, device } : null;
  }
  const { pkg } = origin;
  // Apple's own source is what "Apple Health" already says.
  const app =
    pkg === "" || (source === "APPLE_HEALTH" && pkg.startsWith("com.apple."))
      ? null
      : (APP_NAMES.get(pkg) ?? pkg);
  const device =
    source !== "APPLE_HEALTH"
      ? origin.device
      : app !== null && isCarrier(origin.device)
        ? ""
        : (appleDevice(origin.device) ?? origin.device);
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
