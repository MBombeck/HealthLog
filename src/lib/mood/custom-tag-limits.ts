/**
 * The two ceilings on a person's custom mood tags, in one place. Plain
 * numbers, safe to import on the client.
 */

/** Tags created by hand or through the API (422 over the cap). */
export const MAX_CUSTOM_TAGS_PER_USER = 50;

/**
 * Tags an import may reach (Daylio, #1694). An export carries every activity
 * of years of entries, so the import goes past the hand-made cap rather than
 * dropping activities; a file that would pass this ceiling is refused whole,
 * before anything is written. The tag picker searches past a few dozen tags.
 */
export const MAX_IMPORTED_CUSTOM_TAGS_PER_USER = 500;
