/**
 * The Health Connect records the Android sync takes beyond the export's own
 * tables: the five cycle details, a skin-temperature night and a height.
 * Each maps onto the place HealthLog already has for it: a field of the
 * day's cycle log, the night's `BODY_TEMPERATURE_DEVIATION`, the profile's
 * height.
 */
import type { CervicalMucus, OvulationTest } from "@/generated/prisma/client";
import type { HcRecord } from "@/lib/validations/health-connect-sync";
import { userDayKey } from "@/lib/tz/format";
import { importValue } from "@/lib/integrations/import-value";

import {
  dayKeyFromEpochDay,
  hcCervicalMucus,
  hcExternalId,
  hcLocalEpochDay,
  hcOvulationTest,
  hcProtectedSex,
} from "./mapper";
import { roundPendingRow, type PendingRow } from "./sink";

/** The day-log field a cycle-detail record fills, one field per record type. */
export type HcCycleDetailField =
  | "intermenstrualBleeding"
  | "basalBodyTempC"
  | "ovulationTest"
  | "cervicalMucus"
  | "sexualActivity";

/** The day-log values a cycle-detail field writes. */
export interface HcCycleDetailValues {
  intermenstrualBleeding?: boolean;
  basalBodyTempC?: number | null;
  ovulationTest?: OvulationTest | null;
  cervicalMucus?: CervicalMucus | null;
  sexualActivity?: boolean;
  protectedSex?: boolean | null;
}

/**
 * The values that take a field back to "not logged": what a delete of the
 * record that filled it writes.
 */
export const HC_CYCLE_DETAIL_CLEARED: Readonly<
  Record<HcCycleDetailField, HcCycleDetailValues>
> = {
  intermenstrualBleeding: { intermenstrualBleeding: false },
  basalBodyTempC: { basalBodyTempC: null },
  ovulationTest: { ovulationTest: null },
  cervicalMucus: { cervicalMucus: null },
  sexualActivity: { sexualActivity: false, protectedSex: null },
};

/**
 * One cycle-detail record: the local day it names, the field it fills, and
 * the values (null when the record holds nothing the log can record).
 */
export interface HcCycleDetail {
  dayKey: string;
  field: HcCycleDetailField;
  values: HcCycleDetailValues | null;
}

/** A cycle-detail record onto the day-log field it fills. */
export function mapCycleDetail(
  record: Extract<
    HcRecord,
    {
      type:
        | "IntermenstrualBleedingRecord"
        | "BasalBodyTemperatureRecord"
        | "OvulationTestRecord"
        | "CervicalMucusRecord"
        | "SexualActivityRecord";
    }
  >,
  timezone: string,
): HcCycleDetail {
  const t = Date.parse(record.time);
  const dayKey =
    record.zoneOffsetSeconds === undefined
      ? userDayKey(new Date(t), timezone)
      : dayKeyFromEpochDay(hcLocalEpochDay(t, record.zoneOffsetSeconds));
  switch (record.type) {
    case "IntermenstrualBleedingRecord":
      return {
        dayKey,
        field: "intermenstrualBleeding",
        values: { intermenstrualBleeding: true },
      };
    case "BasalBodyTemperatureRecord":
      return {
        dayKey,
        field: "basalBodyTempC",
        values: { basalBodyTempC: importValue(record.temperature, 2) },
      };
    case "OvulationTestRecord":
      return {
        dayKey,
        field: "ovulationTest",
        values: { ovulationTest: hcOvulationTest(record.result) },
      };
    case "CervicalMucusRecord": {
      const mucus = hcCervicalMucus(record.appearance);
      return {
        dayKey,
        field: "cervicalMucus",
        values: mucus === null ? null : { cervicalMucus: mucus },
      };
    }
    case "SexualActivityRecord":
      return {
        dayKey,
        field: "sexualActivity",
        values: {
          sexualActivity: true,
          protectedSex: hcProtectedSex(record.protectionUsed),
        },
      };
  }
}

/**
 * A skin-temperature session onto one `BODY_TEMPERATURE_DEVIATION` row: the
 * mean of its deltas from the wearable's own baseline, at the session's end,
 * the night value the other wearables report. A session without deltas
 * holds no value.
 */
export function mapSkinTemperature(
  record: Extract<HcRecord, { type: "SkinTemperatureRecord" }>,
  deviceType: string | null,
  origin: string | null,
): { rows: PendingRow[]; skipped: string[] } {
  const end = Date.parse(record.end);
  if (end <= Date.parse(record.start))
    return { rows: [], skipped: ["malformed"] };
  if (record.deltas.length === 0) return { rows: [], skipped: ["no_value"] };
  const mean =
    record.deltas.reduce((sum, d) => sum + d.delta, 0) / record.deltas.length;
  return {
    skipped: [],
    rows: [
      roundPendingRow({
        type: "BODY_TEMPERATURE_DEVIATION",
        value: importValue(mean, 2),
        measuredAt: new Date(end),
        externalId: hcExternalId(record.id),
        sleepStage: null,
        deviceType,
        origin,
      }),
    ],
  };
}

/** A height onto the profile's centimetres, at the record's instant. */
export function mapHeight(
  record: Extract<HcRecord, { type: "HeightRecord" }>,
): { heightCm: number; at: Date } {
  return {
    heightCm: importValue(record.height * 100, 1),
    at: new Date(Date.parse(record.time)),
  };
}
