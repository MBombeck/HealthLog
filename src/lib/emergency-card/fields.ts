/**
 * The request schemas of the emergency card's link and Wallet routes. The
 * field lists and their order are in `./field-constants` (zod-free, read by
 * the client); re-exported here for the server.
 */
import { z } from "zod/v4";

import {
  EMERGENCY_CARD_FIELDS,
  EMERGENCY_LINK_MAX_DAYS,
} from "./field-constants";

export {
  DEFAULT_LINK_FIELDS,
  DEFAULT_WALLET_FIELDS,
  EMERGENCY_CARD_FIELDS,
  EMERGENCY_LINK_MAX_DAYS,
  normaliseFields,
  type EmergencyCardField,
} from "./field-constants";

export const emergencyCardFieldSchema = z.enum(EMERGENCY_CARD_FIELDS);

/** `POST /api/emergency-card/link`. */
export const emergencyCardLinkCreateSchema = z
  .object({
    fields: z.array(emergencyCardFieldSchema).min(1).max(20),
    /** Days until the link stops working; omitted or null lasts until revoked. */
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(EMERGENCY_LINK_MAX_DAYS)
      .nullable()
      .optional(),
  })
  .strict();

/** `POST /api/emergency-card/wallet`: the live link's raw token, if in hand. */
export const emergencyWalletBodySchema = z
  .object({ token: z.string().max(80).optional() })
  .strict();

/** `POST /api/emergency-card/wallet/apple`: make the record's Wallet pass. */
export const emergencyWalletAppleCreateSchema = z
  .object({
    fields: z.array(emergencyCardFieldSchema).min(1).max(20),
    /** Days until the pass's link stops working; omitted or null lasts until withdrawn. */
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(EMERGENCY_LINK_MAX_DAYS)
      .nullable()
      .optional(),
    /**
     * The version of the signing-service sentence the owner accepted. Must
     * be the server's current one when the project's service signs; any
     * value when the operator signs with their own Pass Type ID.
     */
    consentTextVersion: z.string().max(20),
  })
  .strict();
