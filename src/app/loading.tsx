/**
 * v1.8.3 — root-level loading skeleton (dashboard segment + any top-level
 * route without its own `loading.tsx`).
 *
 * Defense-in-depth for the navigation-freeze class: a segment that streams
 * paints this skeleton instead of a blank frame. More specific segments
 * (e.g. `/insights`) provide their own skeleton and take precedence.
 *
 * v1.16.1 — the silhouette now mirrors the dashboard's own in-page loading
 * phase instead of a generic card grid. Pre-fix this fallback painted six
 * EMPTY `bg-card` rectangles in a 3-column grid; the dashboard then swapped
 * to its structured `<TrendCardSkeleton>` strip + `<ChartSkeleton>` band, so
 * the very first frame a user saw was a flash of bare dark cards followed by
 * a layout jump. The fix reuses the exact same silhouette components and the
 * same tile grid (`tileGridClass`)
 * as `src/app/page.tsx` — ONE skeleton source for every load phase, zero
 * intermediate "empty card" state, zero footprint change at swap time.
 */
import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { TrendCardSkeleton } from "@/components/charts/trend-card-skeleton";
import { tileGridClass } from "@/components/dashboard/tiles/tile-grid";
import { Skeleton } from "@/components/ui/skeleton";
import { MAX_DEFAULT_TILES } from "@/lib/dashboard/default-tiles";

/**
 * This fallback paints before any user data exists, so it reserves the
 * default set's footprint (`MAX_DEFAULT_TILES`), the most an account that
 * has not chosen its tiles shows.
 */
const DEFAULT_TILE_COUNT = MAX_DEFAULT_TILES;

export default function RootLoading() {
  return (
    <div data-slot="dashboard-loading" className="space-y-4">
      {/* Header row — title + welcome line, mirroring the dashboard hero
          (`text-2xl` heading + `text-sm` subtitle). */}
      <div>
        <Skeleton className="h-8 w-44 rounded" />
        <Skeleton className="mt-2 h-4 w-64 rounded" />
      </div>
      {/* Tile strip — same auto-fit grid track + structured silhouettes as
          the in-page `data-slot="dashboard-tile-strip-skeleton"` phase. */}
      <div className="@container">
        <div
          aria-hidden="true"
          data-slot="dashboard-tile-strip-skeleton"
          className={tileGridClass(DEFAULT_TILE_COUNT)}
        >
          {Array.from({ length: DEFAULT_TILE_COUNT }).map((_, i) => (
            <TrendCardSkeleton key={`tile-skeleton-${i}`} />
          ))}
        </div>
      </div>
      {/* Chart band — the first chart cell's silhouette (header row + range
          tabs + chart area), identical to the reveal-gated cells' overlay. */}
      <ChartSkeleton />
    </div>
  );
}
