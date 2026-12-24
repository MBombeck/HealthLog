/**
 * The app categories a screen-time day is split into: Android's
 * `ApplicationInfo.category` values, with `other` for an app that declares
 * none. A leaf module, read by the wire schema, the writer and the readers.
 */
export const SCREEN_TIME_CATEGORIES = [
  "social",
  "video",
  "game",
  "audio",
  "news",
  "productivity",
  "maps",
  "image",
  "accessibility",
  "other",
] as const;

export type ScreenTimeCategory = (typeof SCREEN_TIME_CATEGORIES)[number];

/** The aggregate metric one screen-time day rides on the sync batch as. */
export const SCREEN_TIME_DAY_METRIC = "SCREEN_TIME_DAY";

/** Apps per day the phone may send, largest first. */
export const SCREEN_TIME_MAX_APPS = 200;
