/**
 * The translation key of a built-in mood tag, from the key an entry carries:
 * `worked_out` is `mood.tag.workedOut`. It holds for every tag the migrations
 * seeded, retired ones included (`tag-label-key.test.ts`), so an entry can name
 * its tags without reading the catalogue.
 */
export function catalogTagLabelKey(key: string): string {
  return `mood.tag.${key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}`;
}

/** A tag the person made: its name is their own, never a translation. */
export function isCustomTagKey(key: string): boolean {
  return key.startsWith("custom:");
}
