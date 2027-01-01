/**
 * The plans counted from the last dose, by schedule id, where one stands
 * beside another plan (`rolling-plans.ts`): the takes of each, the position its
 * next dose is counted from, and the doses skipped. The latest take of the
 * medication places none of them.
 */
export type RollingPlans = ReadonlyMap<
  string,
  { takes: readonly Date[]; anchor: Date | null; skipped?: readonly Date[] }
>;
