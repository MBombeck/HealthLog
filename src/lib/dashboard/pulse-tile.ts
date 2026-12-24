/**
 * Which statistic the pulse tile shows: the one rule the web tile and the
 * native summary card both read.
 *
 * With resting rows the tile is the resting heart rate (one figure a day,
 * judged against the resting band); without them it is the pulse, and no
 * resting band colours it (it would mark workout heart rate as "outside
 * target"). Pure, so the client tile and the server summary share it.
 */
export type PulseTileMeasure = "RESTING_HEART_RATE" | "PULSE";

export function pulseTileMeasure(restingCount: number): PulseTileMeasure {
  return restingCount > 0 ? "RESTING_HEART_RATE" : "PULSE";
}
