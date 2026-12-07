/**
 * The issue body for a SMART Health Card (#1437): which of the record's own
 * lab results and vaccinations go on the card. Ids only; everything the card
 * says is read from the rows server-side.
 */
import { z } from "zod/v4";

/** Items on one card. Past this a card no longer fits one QR code anyway. */
export const HEALTH_CARD_MAX_ITEMS = 30;

const ids = z
  .array(z.string().trim().min(1).max(64))
  .max(HEALTH_CARD_MAX_ITEMS);

export const healthCardIssueSchema = z
  .object({
    labResultIds: ids.default([]),
    vaccinationIds: ids.default([]),
  })
  .strict()
  .refine(
    (body) =>
      body.labResultIds.length + body.vaccinationIds.length >= 1 &&
      body.labResultIds.length + body.vaccinationIds.length <=
        HEALTH_CARD_MAX_ITEMS,
    {
      message: `Choose between 1 and ${HEALTH_CARD_MAX_ITEMS} items`,
      path: ["labResultIds"],
    },
  );

export type HealthCardIssueInput = z.infer<typeof healthCardIssueSchema>;
