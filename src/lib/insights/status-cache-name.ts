/**
 * The single builder of a status note's name. The shape is part of the
 * contract between the generators, the queue and this store, so it is built
 * in one place only.
 */
export function statusCacheAction(scope: string, locale: string): string {
  return `insights.${scope}-status.${locale}`;
}

const CACHE_ACTION_SHAPE = /^insights\.(.+)-status\.([^.]+)$/;

/** The row key behind a note's name, or `null` for a name of another shape. */
export function statusCacheKey(
  cacheAction: string,
): { metric: string; locale: string } | null {
  const match = CACHE_ACTION_SHAPE.exec(cacheAction);
  if (!match) return null;
  return { metric: match[1], locale: match[2] };
}
