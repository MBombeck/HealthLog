/**
 * The preventive-care rows a record shows: one rule for the list, the digest,
 * the navigation count, the calendar feed, the insights and the MCP tool.
 *
 * - Not an appointment. A booked visit's one-shot reminder rides the same
 *   engine with `origin: ENCOUNTER`; it is no check-up, and the DTO mapper
 *   refuses such a row outright (`encounter-reminder-exclusion.test.ts`).
 * - Not a measurement of a switched-off module. The push already kept quiet
 *   about it while the list, the count and the assistant went on asking. A
 *   core vital and a free-text reminder belong to no module, and neither does
 *   a booster: a person agreed to it, and switching the vaccinations off does
 *   not take it back (see `vaccinations` in `modules/registry.ts`).
 */
import type { MeasurementType, Prisma } from "@/generated/prisma/client";
import { resolveModuleMap } from "@/lib/modules/gate";
import { moduleForMeasurementType } from "@/lib/modules/measurement-scope";
import { measurementTypeEnum } from "@/lib/validations/measurement";

export async function checkupsWhere(
  userId: string,
  /** The record's module map, from a caller that has already resolved it. */
  resolved?: Awaited<ReturnType<typeof resolveModuleMap>>,
): Promise<Prisma.MeasurementReminderWhereInput> {
  const modules = resolved ?? (await resolveModuleMap(userId));
  const hidden = (measurementTypeEnum.options as MeasurementType[]).filter(
    (type) => {
      const owner = moduleForMeasurementType(type);
      return owner !== null && modules[owner] === false;
    },
  );
  return {
    userId,
    deletedAt: null,
    origin: { not: "ENCOUNTER" },
    // Written out: `NOT IN` alone would drop the rows without a type.
    ...(hidden.length > 0 && {
      AND: [
        {
          OR: [
            { measurementType: null },
            { measurementType: { notIn: hidden } },
          ],
        },
      ],
    }),
  };
}
