/**
 * The sleep session a source named for a stored sleep row, read from the
 * row's externalId. A source that scores each sleep as its own record says
 * which rows belong together, and whether the record is a nap; the night
 * reader (`analytics/sleep-night.ts`) keeps such a record a session of its
 * own whatever the time to the next one, and applies the proximity rule only
 * to rows no source marked.
 *
 * WHOOP keys every stage row of a sleep under the sleep's id
 * (`whoop/map.ts`): `<sleep_id>:seg:<tag>` and `<sleep_id>:sleep_in_bed`
 * for a sleep, `<sleep_id>:nap:seg:<tag>` and `<sleep_id>:nap:sleep_in_bed`
 * for a nap. Legacy indexed ids (`<sleep_id>:seg:<tag>:<i>`) carry the same
 * prefix. A row whose id has none of these shapes is unmarked.
 */
import type { MeasurementSource } from "@/generated/prisma/client";

export interface SleepSessionMark {
  /** Stable per recorded session, unique across sources. */
  key: string;
  /** The source scored the session as a nap. */
  nap: boolean;
}

const WHOOP_SLEEP_ROW = /^([^:]+):(nap:)?(?:seg:|sleep_in_bed$)/;

/** The id tag a WHOOP nap's stage rows carry after the sleep id. */
export const WHOOP_NAP_TAG = "nap:";

export function sleepSessionMarkOf(
  source: MeasurementSource | null | undefined,
  externalId: string | null | undefined,
): SleepSessionMark | null {
  if (source !== "WHOOP" || !externalId) return null;
  const m = WHOOP_SLEEP_ROW.exec(externalId);
  if (!m) return null;
  return { key: `WHOOP:${m[1]}`, nap: m[2] !== undefined };
}
