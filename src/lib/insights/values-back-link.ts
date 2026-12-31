/**
 * v1.10.2 — resolve the back-link target for `/insights/values/[type]`.
 *
 * The "show all readings" link (built by `<SubPageShell>`) carries the
 * originating metric page as a `from` query param so the values sub-page can
 * return the user to where they drilled in from (e.g. `weight → show all
 * values → back to weight`) rather than always to the Insights overview.
 *
 * `/insights/relations` is reached the same way, from a person's own metric
 * (`/custom-metrics/<id>`) as well.
 *
 * The param is sanitised to one of those two internal paths — a single
 * leading slash, no protocol / host, no protocol-relative `//` — so a crafted
 * `?from=` value can never become an off-site or protocol-relative navigation
 * target. Anything that fails the check falls back to the Insights overview.
 */
export const INSIGHTS_OVERVIEW = "/insights";

const ORIGINS = ["/insights/", "/custom-metrics/"] as const;

export function resolveValuesBackHref(from: string | null | undefined): string {
  if (
    from &&
    ORIGINS.some(
      (origin) => from.startsWith(origin) && !from.startsWith(`${origin}/`),
    )
  ) {
    return from;
  }
  return INSIGHTS_OVERVIEW;
}
