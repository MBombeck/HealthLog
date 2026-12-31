"use client";

import dynamic from "next/dynamic";

import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import {
  CUSTOM_METRIC_CHANNEL_PREFIX,
  DISCOVERY_BEHAVIOURS,
  DISCOVERY_OUTCOMES,
  EXTENDED_CHANNEL_KEYS,
} from "@/lib/insights/correlation-channels";
import {
  pairsOf,
  useCorrelationDiscovery,
} from "@/lib/queries/use-correlation-discovery";

/**
 * Most pages have no relation to show, so the card itself (the list, its
 * dismiss action, the link's page table) loads with the first one that has.
 */
const MetricRelationsFrame = dynamic(() =>
  import("./metric-relations-frame").then((m) => m.MetricRelationsFrame),
);

/** The channels the scan pairs, so a page about none of them asks nothing. */
const SCANNED: ReadonlySet<string> = new Set([
  ...DISCOVERY_BEHAVIOURS,
  ...DISCOVERY_OUTCOMES,
  ...EXTENDED_CHANNEL_KEYS,
]);

/**
 * The relations the discovery scan found for the value a page is about.
 *
 * Nothing shows until there is one: no empty card and no error on a page that
 * is about something else. The read is computed over the whole record, so
 * inside a shared one it is asked for only by somebody who manages all of it,
 * which is what the route admits.
 */
export function MetricRelationsCard({
  channels,
}: {
  /** The scan's channel keys, which are the measurement types. */
  channels: ReadonlyArray<string | undefined>;
}) {
  const caps = useRecordCapabilities();
  const readable =
    !caps.inSharedRecord || (caps.level === "manage" && caps.sections === null);
  const keys = channels.filter((key) => key !== undefined);
  const scanned = keys.some(
    (key) => SCANNED.has(key) || key.startsWith(CUSTOM_METRIC_CHANNEL_PREFIX),
  );
  const { data } = useCorrelationDiscovery(readable && scanned);
  const pairs =
    readable && scanned && data ? pairsOf(data.discovered, keys) : [];
  if (pairs.length === 0) return null;
  return <MetricRelationsFrame pairs={pairs} />;
}
