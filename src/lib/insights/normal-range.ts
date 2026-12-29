/** A normal range as the registries, the age tables and MCP carry it. */
export interface MetricNormalRange {
  low: number;
  high: number;
  /**
   * Where values below `low` stop being unremarkable. Set for the resting
   * pulse alone (`resting-pulse-range.ts`): from here to `low` a value is
   * outside the normal range and still nothing to point out.
   */
  unremarkableLow?: number;
}
