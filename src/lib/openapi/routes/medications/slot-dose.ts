/**
 * The amount a scheduled dose is for, as every read of a dose publishes it
 * (`src/lib/medications/scheduling/slot-dose.ts`).
 */
import { z } from "zod/v4";

export const slotDoseSchema = z
  .object({
    dose: z
      .string()
      .nullable()
      .describe(
        "The dose text that applies to this slot. Null when no text does for certain; then read `units` and `unit`.",
      ),
    units: z
      .number()
      .nullable()
      .describe(
        "How many units the slot takes from stock (halves and quarters included). Null when `ambiguous`, and where an earlier version of the plan took another amount than today's.",
      ),
    unit: z
      .string()
      .nullable()
      .describe(
        "What `units` counts, a dose unit key such as `tablets`, `capsules` or `puffs`. Null when the record does not say it for certain: never put a unit of your own beside `units` then.",
      ),
    differs: z
      .boolean()
      .describe(
        "The slot is for another amount than the medication's `dose` says. With `dose` and `unit` both null, say that the amount differs and point to the plan.",
      ),
    ambiguous: z
      .boolean()
      .describe(
        "Two plans with different amounts share this instant. No amount is given: never add them up or pick one, point to the plan.",
      ),
  })
  .meta({
    id: "SlotDose",
    description:
      "Since v1.51.0. The amount one scheduled dose is for, resolved from the plan the slot belongs to by the plan's own rhythm (weekday, interval, cycle, validity). A slot a clock change moved keeps the amount of the plan it came from. Show it in this order: `ambiguous`, point to the plan and name no amount; `dose`, that text; `units` with `unit`, the count (\"2 tablets\"); `differs`, say that the amount differs from the usual one and point to the plan. A strength is never converted into a count or back. An amount recorded with the dose (`doseTaken`) goes before all of it. Never fall back to the medication's `dose` where this is null.",
  });

export const slotDoseField = slotDoseSchema
  .nullable()
  .describe(
    "Since v1.51.0. The amount of a dose still to be recorded (see `SlotDose`): one coming, due or overdue, or one missed today or in the last six hours of the day before. The day list, the dose history and the current dose give the same answer for the same slot. Where the slot belongs to an earlier version of the plan with another amount than today's, `differs` is true with `dose`, `units` and `unit` null, for an older missed dose too: name no amount and point to the plan, the supply takes the units of that time. Null means the amount is not known, and never lets a client show the medication's `dose` instead: the row is on no slot, the dose is answered (only `doseTaken` says what was taken) or too old to be caught up on, or it is an older missed one whose plan is the same today. A dose on no slot counts as the as-needed plan's when the medication has one (or several alike), else as the medication's own `dose` and `unitsPerDose`, never as a scheduled plan's; when the as-needed plans differ, name no amount. One exception: when all plans of the medication count from the last dose (`rollingIntervalDays`), every dose counts as theirs, an extra one included. Announced by the key `medication.slot-dose` in `features` on `GET /api/version`.",
  );

export const nextDoseField = slotDoseSchema
  .nullable()
  .optional()
  .describe(
    "Since v1.51.0. The amount of the dose `nextDueAt` names (see `SlotDose`), present where `nextDueAt` is computed. Null when no dose is next, or when its amount is not known; never show the medication's `dose` as its amount then. Announced by the key `medication.slot-dose`.",
  );
