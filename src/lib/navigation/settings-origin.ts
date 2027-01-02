/**
 * Which page a person left for its settings.
 *
 * A page's wrench can lead into Settings, where the way back named the
 * settings list and not the page. The link carries the page
 * (`?from=/medications`) and the settings page's back link returns there.
 * In the address, so a reload keeps it.
 */
export const SETTINGS_ORIGIN_PARAM = "from";

/** `href` into Settings, carrying the page it is opened from. */
export function withSettingsOrigin(
  href: string,
  pathname: string | null,
): string {
  // From one settings page to another the settings list is the way back.
  if (!pathname || pathname.startsWith("/settings")) return href;
  const [path, hash] = href.split("#");
  const query = new URLSearchParams({ [SETTINGS_ORIGIN_PARAM]: pathname });
  return `${path}?${query}${hash ? `#${hash}` : ""}`;
}
