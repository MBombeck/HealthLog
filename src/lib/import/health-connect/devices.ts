/**
 * The devices of a Health Connect export (`device_info_table`): the class the
 * source picker ranks by, and the maker and model that go into a record's
 * origin beside its app.
 */
import { buildHealthConnectOrigin } from "@/lib/measurements/reading-origin";

import { deviceClassFromHc } from "./mapper";
import { hcInt, type HcTable, type HealthConnectDb } from "./reader";

export class HcDeviceLookup {
  private readonly classes = new Map<number, string | null>();
  private readonly names = new Map<
    number,
    { manufacturer: string | null; model: string | null }
  >();

  async load(hc: HealthConnectDb): Promise<void> {
    if (!hc.usable("device_info_table", ["row_id", "device_type"])) return;
    const named = hc.usable("device_info_table", ["manufacturer", "model"]);
    for (const row of await hc.all(
      `SELECT row_id, device_type${named ? ", manufacturer, model" : ""} FROM device_info_table`,
    )) {
      const id = hcInt(row.row_id);
      if (id === null) continue;
      this.classes.set(id, deviceClassFromHc(hcInt(row.device_type)));
      if (!named) continue;
      this.names.set(id, {
        manufacturer:
          typeof row.manufacturer === "string" ? row.manufacturer : null,
        model: typeof row.model === "string" ? row.model : null,
      });
    }
  }

  /** `, device_info_id` for a record table that has the column, else nothing. */
  static column(hc: HealthConnectDb, table: HcTable): string {
    return hc.columns(table)?.has("device_info_id") ? ", device_info_id" : "";
  }

  /** The device class of a record's `device_info_id`, null when unknown. */
  classOf(deviceId: unknown): string | null {
    const id = hcInt(deviceId);
    return id === null ? null : (this.classes.get(id) ?? null);
  }

  /**
   * The app and device behind a record, the value the live sync stores for
   * the same record.
   */
  origin(pkg: string | undefined, deviceId: unknown): string | null {
    const id = hcInt(deviceId);
    const names = id === null ? undefined : this.names.get(id);
    return buildHealthConnectOrigin({
      package: pkg,
      manufacturer: names?.manufacturer,
      model: names?.model,
    });
  }
}
