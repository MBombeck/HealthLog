/**
 * The pairing of a phone: the one-time code the web shows, and what the app
 * gets for it.
 */
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/validations/datetime";

/** The one-time pairing code: `hcp_` and 32 lowercase hex characters. */
export const HC_PAIRING_CODE_PATTERN = /^hcp_[0-9a-f]{32}$/;

export const hcPairRequestSchema = z
  .object({
    // The web shows the code in groups, so it may be typed with their spaces.
    code: z
      .string()
      .overwrite((typed) => typed.replace(/\s+/g, "").toLowerCase())
      .regex(HC_PAIRING_CODE_PATTERN)
      .meta({
        description:
          "The one-time code, `hcp_` and 32 hex. Spaces and capitals are ignored, so a typed code works as shown.",
      }),
    installId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{16,128}$/)
      .meta({
        description:
          "A random id the app generates once per install. Pairing again with the same id renews that phone's connection instead of adding a second one; no later request sends it.",
      }),
    deviceModel: z.string().trim().min(1).max(128).optional(),
    appVersion: z.string().trim().min(1).max(32).optional(),
  })
  .strict()
  .meta({ id: "HealthConnectPairRequest" });

export const hcPairResultSchema = z
  .object({
    token: z.string().meta({
      description:
        "An `hlk_` Bearer token with the single scope `health-connect:write`. Shown once.",
    }),
    tokenExpiresAt: isoDateTime(),
    deviceId: z.string(),
    server: z.object({ version: z.string() }),
  })
  .meta({ id: "HealthConnectPairResult" });

export const hcPairingResultSchema = z
  .object({
    code: z.string().regex(HC_PAIRING_CODE_PATTERN),
    expiresAt: isoDateTime(),
    link: z.string().meta({
      description:
        "`healthlog-sync://pair?server=<origin>&code=<code>`, the payload of the QR code.",
    }),
  })
  .meta({ id: "HealthConnectPairingResult" });
