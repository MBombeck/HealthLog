"use client";

import type { StatusChipTone } from "@/components/ui/status-chip";
import type { OverviewChannelKey } from "@/lib/integrations/overview";
import { useIntegrationOverview } from "@/lib/queries/use-integration-overview";

/**
 * The chip a channel card shows in its header: off until the channel is set
 * up and switched on, otherwise the status the integrations overview resolved
 * for it (`resolveChannelState`, the one channel rule), read from the cache
 * the Integrations page already holds.
 */
export function useChannelStatusTone(
  key: OverviewChannelKey,
  isAuthenticated: boolean,
  live: boolean,
): StatusChipTone {
  const overview = useIntegrationOverview(isAuthenticated);
  if (!live) return "off";
  const item = overview.data?.items.find((entry) => entry.key === key);
  return item?.status === "error" ? "error" : "active";
}
