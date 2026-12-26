"use client";

import { useQuery } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { apiGet } from "@/lib/api/api-fetch";
import { buildWhoBmiBands, type ValueBand } from "@/lib/analytics/value-bands";
import { queryKeys } from "@/lib/query-keys";

/**
 * The height of the record on screen. `useAuth()` is the person at the
 * keyboard, and under a switch that is the delegate, so inside somebody
 * else's record the height comes from a read that knows which record is on
 * screen (`recordHeightCm`, the targets route or the dashboard snapshot).
 * `undefined` while that read is in flight: neither "has a height" nor "has
 * none" yet, so a card gated on it neither appears nor vanishes early.
 */
export function recordHeightCm(
  inSharedRecord: boolean,
  viewerHeightCm: number | null | undefined,
  recordHeight: number | null | undefined,
): number | null | undefined {
  return inSharedRecord ? recordHeight : (viewerHeightCm ?? null);
}

const BMI_BANDS = buildWhoBmiBands();

/**
 * The record's height for a BMI view, and the BMI chart's bands. The bands
 * are drawn only where `/api/insights/targets` names a BMI range, which it
 * does only where the adult WHO cut-offs apply (not on a child's record, not
 * in a pregnancy). `bands` asks for them; without it the read runs only
 * inside somebody else's record, where the height needs it.
 */
export function useRecordHeight({
  enabled = true,
  bands = false,
}: { enabled?: boolean; bands?: boolean } = {}): {
  heightCm: number | null;
  known: boolean;
  bmiBands: ValueBand[] | undefined;
} {
  const { isAuthenticated, user } = useAuth();
  const { inSharedRecord } = useRecordCapabilities();
  const { data: targets } = useQuery({
    queryKey: queryKeys.insightsTargets(),
    queryFn: () =>
      apiGet<{
        targets: ReadonlyArray<{ type: string; range: unknown }>;
        profile?: { heightCm: number | null };
      }>("/api/insights/targets"),
    enabled: isAuthenticated && enabled && (inSharedRecord || bands),
  });
  const heightCm = recordHeightCm(
    inSharedRecord,
    user?.heightCm,
    targets ? (targets.profile?.heightCm ?? null) : undefined,
  );
  const bmiRange = targets?.targets?.find((entry) => entry.type === "BMI");
  return {
    heightCm: heightCm ?? null,
    known: heightCm !== undefined,
    bmiBands: bands && bmiRange?.range ? BMI_BANDS : undefined,
  };
}
