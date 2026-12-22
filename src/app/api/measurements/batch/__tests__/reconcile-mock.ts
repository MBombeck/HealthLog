/**
 * The set reconciler for the route tests that stand in a reconciler of their
 * own: every entry of a chunk goes through that stand-in, in input order,
 * with the exact-match rule resolved for the entry. What the set reconciler
 * does in sets is the integration suite's to prove
 * (`tests/integration/query-budget-hot-routes.test.ts`).
 */
type Options = {
  exactExternalMatch?: string | ((desired: { externalId: string }) => string);
};

type Single = (...args: never[]) => Promise<unknown>;

export function withSetReconciler<
  T extends { reconcileExternalMeasurement: Single },
>(mocked: T) {
  return {
    ...mocked,
    reconcileExternalMeasurements: async (
      tx: never,
      batch: ReadonlyArray<{ externalId: string }>,
      options: Options = {},
    ) => {
      const verdicts: unknown[] = [];
      for (const desired of batch) {
        const rule = options.exactExternalMatch;
        const exactExternalMatch =
          typeof rule === "function" ? rule(desired) : rule;
        verdicts.push(
          await mocked.reconcileExternalMeasurement(
            tx,
            desired as never,
            { exactExternalMatch } as never,
          ),
        );
      }
      return verdicts;
    },
  };
}
