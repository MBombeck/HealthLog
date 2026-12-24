/**
 * The origin completion the Health Connect write path applies to stored rows
 * a record arriving again names (`@/lib/import/health-connect/sink`).
 */
import { completedHealthConnectOrigin } from "@/lib/measurements/reading-origin";

/**
 * Stored rows whose origin a record arriving again completes
 * (`completedHealthConnectOrigin`), grouped by the origin they take. `from`
 * holds the stored values being completed, so the write only touches a row
 * still holding one of them (or none).
 */
export class OriginCompletions implements Iterable<
  [string, { ids: string[]; from: string[] }]
> {
  private readonly byOrigin = new Map<
    string,
    { ids: string[]; from: string[] }
  >();

  add(
    id: string,
    stored: string | null,
    incoming: string | null | undefined,
  ): void {
    const origin = completedHealthConnectOrigin(stored, incoming);
    if (origin === null) return;
    const group = this.byOrigin.get(origin) ?? { ids: [], from: [] };
    group.ids.push(id);
    if (stored !== null && !group.from.includes(stored))
      group.from.push(stored);
    this.byOrigin.set(origin, group);
  }

  [Symbol.iterator]() {
    return this.byOrigin[Symbol.iterator]();
  }
}
