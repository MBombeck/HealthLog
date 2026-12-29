/**
 * One slot per instant. A clock time the spring change skips moves past the
 * gap (02:30 becomes 03:30), where another time of the same schedule may
 * already sit. A dose is stored under its instant, so of two slots there one
 * could never be answered and read as missed. Both times name the schedule's
 * one dose; the slot keeps the later label, the time the clock really shows.
 */
export function distinctInstants<T extends { at: Date; timeOfDay: string }>(
  slots: T[],
): T[] {
  const kept: T[] = [];
  for (const slot of slots) {
    const last = kept[kept.length - 1];
    if (last?.at.getTime() !== slot.at.getTime()) kept.push(slot);
    else if (slot.timeOfDay > last.timeOfDay) kept[kept.length - 1] = slot;
  }
  return kept;
}
