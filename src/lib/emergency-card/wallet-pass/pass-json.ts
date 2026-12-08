/**
 * The `pass.json` an emergency-card pass may have (v1.50): a closed schema of
 * exactly the keys the builder writes, and the field limits of both styles.
 *
 * The builder's output is parsed against it before anything is bundled, so a
 * key that is not here (`locations`, `relevantDates`, `nfc`, `userInfo`,
 * `appLaunchURL`, a second barcode) can never reach a pass by accident, and a
 * layout change that would overflow a style throws in a test instead of
 * being cut by Wallet on a phone.
 *
 * One `pass.json` carries two styles: `posterGeneric` (iOS 27, a full-bleed
 * artwork with a material strip at the bottom) and `generic` (every older
 * system and the Watch), which Wallet falls back to when it does not know
 * the poster style.
 */
import { z } from "zod/v4";

const fieldKey = z.string().regex(/^[a-z][a-z0-9_]*$/);
const iso = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "W3C date, UTC");

export const passFieldSchema = z
  .object({
    key: fieldKey,
    label: z.string().min(1).optional(),
    value: z.string().min(1),
    attributedValue: z.string().optional(),
    dateStyle: z.literal("PKDateStyleMedium").optional(),
    ignoresTimeZone: z.literal(true).optional(),
    dataDetectorTypes: z
      .array(z.literal("PKDataDetectorTypePhoneNumber"))
      .optional(),
  })
  .strict();

export type PassField = z.infer<typeof passFieldSchema>;

const fields = z.array(passFieldSchema);

/**
 * Field limits per style and area. Apple allows four primary fields on a
 * poster, but Wallet shows one row of two under the QR code, so two is the
 * limit until a device shows a clean second row; the generic style puts
 * secondary and auxiliary fields in one row beside a square code, where a
 * fourth is cut.
 *
 * A pass without a QR code (v1.51, chosen by its owner) has the code's room
 * for text: the poster takes Apple's four primary fields, two rows of two,
 * and the generic style a full row each for secondary and auxiliary fields.
 */
export const FIELD_LIMITS = {
  poster: { headerFields: 1, primaryFields: 2, footerFields: 1 },
  generic: { headerFields: 3, primaryFields: 1, secondaryAndAuxiliary: 3 },
  posterNoCode: { primaryFields: 4 },
  genericNoCode: { secondaryFields: 4, auxiliaryFields: 4 },
} as const;

const rgb = z.string().regex(/^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/);

export const walletPassJsonSchema = z
  .object({
    formatVersion: z.literal(1),
    passTypeIdentifier: z.string().regex(/^pass\.[A-Za-z0-9.-]+$/),
    teamIdentifier: z.string().regex(/^[A-Z0-9]{10}$/),
    serialNumber: z.uuid(),
    authenticationToken: z.string().regex(/^[0-9a-f]{64}$/),
    webServiceURL: z
      .url({ protocol: /^https$/ })
      .endsWith("/api/wallet/apple/"),
    organizationName: z.string().min(1),
    description: z.string().min(1),
    logoText: z.string().min(1),
    sharingProhibited: z.literal(true),
    expirationDate: iso.optional(),
    voided: z.boolean(),
    backgroundColor: rgb,
    foregroundColor: rgb,
    labelColor: rgb,
    footerBackgroundColor: rgb,
    barcodes: z
      .array(
        z
          .object({
            format: z.literal("PKBarcodeFormatQR"),
            message: z.url({ protocol: /^https$/ }),
            messageEncoding: z.literal("iso-8859-1"),
            altText: z.string().min(1),
          })
          .strict(),
      )
      .length(1)
      .optional(),
    featuredActions: z
      .array(
        z
          .object({
            identifier: z.literal("ice"),
            type: z.literal("call"),
            url: z.string().regex(/^tel:\+?\d{6,15}$/),
          })
          .strict(),
      )
      .max(1)
      .optional(),
    posterGeneric: z
      .object({
        headerFields: fields.max(FIELD_LIMITS.poster.headerFields),
        primaryFields: fields
          .min(1)
          .max(FIELD_LIMITS.posterNoCode.primaryFields),
        footerFields: fields.max(FIELD_LIMITS.poster.footerFields),
        additionalInfoFields: fields,
        backFields: fields,
      })
      .strict(),
    generic: z
      .object({
        headerFields: fields.max(FIELD_LIMITS.generic.headerFields),
        primaryFields: fields.min(1).max(FIELD_LIMITS.generic.primaryFields),
        secondaryFields: fields,
        auxiliaryFields: fields,
        backFields: fields,
      })
      .strict(),
  })
  .strict()
  .superRefine((pass, ctx) => {
    const g = pass.generic;
    const issue = (path: string[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    if (!pass.barcodes) {
      if (g.secondaryFields.length > FIELD_LIMITS.genericNoCode.secondaryFields)
        issue(["generic", "secondaryFields"], "at most four");
      if (g.auxiliaryFields.length > FIELD_LIMITS.genericNoCode.auxiliaryFields)
        issue(["generic", "auxiliaryFields"], "at most four");
      return;
    }
    // The code takes the room of the second poster row and of the generic
    // row's fourth field.
    if (
      pass.posterGeneric.primaryFields.length >
      FIELD_LIMITS.poster.primaryFields
    ) {
      issue(["posterGeneric", "primaryFields"], "at most two beside a QR code");
    }
    if (
      g.secondaryFields.length + g.auxiliaryFields.length >
      FIELD_LIMITS.generic.secondaryAndAuxiliary
    ) {
      issue(
        ["generic"],
        "at most three secondary and auxiliary fields together",
      );
    }
  });

export type WalletPassJson = z.infer<typeof walletPassJsonSchema>;

/** Parse the builder's output; throws with every issue on a bad pass. */
export function assertWalletPassJson(value: unknown): WalletPassJson {
  const parsed = walletPassJsonSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `pass.json does not hold: ${parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data;
}
