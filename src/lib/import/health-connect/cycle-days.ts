/**
 * Health Connect menstruation onto cycle day-logs: the one write the export
 * import and the Android sync share.
 *
 * One day-log per day, source `HEALTH_CONNECT`, never over a day the person
 * or another source already logged (that day is theirs), and never over a
 * day the person deleted in HealthLog, singly or with all cycle data while
 * the write was running (`refused`); a day the sync deleted
 * because Health Connect did may come back. The day is
 * attributed to the cycle whose start precedes it, as the export import has
 * always done, and the account's sensitive-category flag is resolved once.
 */
import type { FlowLevel, PrismaClient } from "@/generated/prisma/client";
import {
  upsertCycleDayLog,
  type DayLogWriteResult,
} from "@/lib/cycle/day-log-write";
import type { DeletionMark } from "@/lib/cycle/deletion-guard";
import { cycleDeletionMark } from "@/lib/cycle/stored-data";
import { isStableExternalId } from "@/lib/validations/external-id";
import type { HcCycleDetailValues } from "./records";

const SOURCE = "HEALTH_CONNECT" as const;

export class HcCycleWriter {
  private constructor(
    private readonly userId: string,
    private readonly tz: string | null,
    private readonly cycles: ReadonlyArray<{ id: string; startDate: string }>,
    private readonly encryptSensitive: boolean,
    private readonly deletionMark: DeletionMark,
  ) {}

  static async load(
    prisma: PrismaClient,
    userId: string,
    tz: string | null,
    /**
     * Read before the days to write were looked up (`cycleDeletionMark`). A
     * file the person imports counts from here on.
     */
    readMark?: DeletionMark,
  ): Promise<HcCycleWriter> {
    const deletionMark =
      readMark === undefined
        ? await cycleDeletionMark(prisma, userId)
        : readMark;
    const [cycles, profile] = await Promise.all([
      prisma.menstrualCycle.findMany({
        where: { userId, deletedAt: null },
        orderBy: { startDate: "asc" },
        select: { id: true, startDate: true },
      }),
      prisma.cycleProfile.findUnique({
        where: { userId },
        select: { sensitiveCategoryEncryption: true },
      }),
    ]);
    return new HcCycleWriter(
      userId,
      tz,
      cycles,
      profile?.sensitiveCategoryEncryption ?? true,
      deletionMark,
    );
  }

  /** Whether a day already logged with `source` may be written by Health Connect. */
  static mayWrite(priorSource: string | null | undefined): boolean {
    return (
      priorSource === undefined ||
      priorSource === null ||
      priorSource === SOURCE
    );
  }

  private owningCycle(date: string): string | null {
    let id: string | null = null;
    for (const c of this.cycles) {
      if (c.startDate <= date) id = c.id;
      else break;
    }
    return id;
  }

  /**
   * Write one day's flow under `externalId`. The id is the record's own
   * (`hc:<uuid>`, `hc:<uuid>:<epoch day>`) or the export's `hccycle:<day>`;
   * the stability floor is applied here too, so no caller writes a rotating
   * identity.
   */
  async write(
    dayKey: string,
    flow: FlowLevel,
    externalId: string,
  ): Promise<DayLogWriteResult> {
    if (!isStableExternalId(externalId)) {
      throw new Error("Health Connect cycle day id is not a stable identity");
    }
    return upsertCycleDayLog(
      this.userId,
      {
        date: dayKey,
        flow,
        source: SOURCE,
        externalId,
        loggedAt: `${dayKey}T12:00:00.000Z`,
      } as Parameters<typeof upsertCycleDayLog>[1],
      this.tz,
      this.owningCycle(dayKey),
      this.encryptSensitive,
      {
        refuseDayDeletedInHealthLog: true,
        deletionMark: this.deletionMark,
      },
    );
  }

  /**
   * Write fields of one day without claiming the day for a record: a
   * cycle-detail record's field, or the cleared values a delete writes. The
   * day is found by its date, so a day a flow or period record owns keeps
   * that record's id; a day no record names yet starts without one. The
   * same refusal as {@link write} holds for a day the person deleted.
   */
  async writeFields(
    dayKey: string,
    values: HcCycleDetailValues & { flow?: FlowLevel | null },
  ): Promise<DayLogWriteResult> {
    return upsertCycleDayLog(
      this.userId,
      {
        date: dayKey,
        ...values,
        source: SOURCE,
        loggedAt: `${dayKey}T12:00:00.000Z`,
      } as Parameters<typeof upsertCycleDayLog>[1],
      this.tz,
      this.owningCycle(dayKey),
      this.encryptSensitive,
      {
        refuseDayDeletedInHealthLog: true,
        deletionMark: this.deletionMark,
      },
    );
  }
}
