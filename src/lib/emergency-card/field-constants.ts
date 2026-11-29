/**
 * The items an emergency card can show (v1.49). Mirrors the Prisma enum
 * `EmergencyCardField` one for one; the order is the card's reading order:
 * who the card is about, then what a first responder needs first.
 *
 * No schema library here: the card page, its field picker and the Wallet
 * card read these lists in the browser, and importing them from the schema
 * module put zod on the card's first load (about 30 KB gzip). The request
 * schemas live in `./fields`, which re-exports everything below for server
 * code.
 */
export const EMERGENCY_CARD_FIELDS = [
  "NAME",
  "BLOOD_TYPE",
  "ALLERGIES",
  "CONDITIONS",
  "MEDICATIONS",
  "PREGNANCY",
  "IMPLANTS",
  "CONTACTS",
  "ADVANCE_DIRECTIVE",
  "ORGAN_DONOR",
  "NOTE",
  "DATE_OF_BIRTH",
] as const;

export type EmergencyCardField = (typeof EMERGENCY_CARD_FIELDS)[number];

/**
 * What the link form ticks before the owner changes anything: what a first
 * responder acts on. The name, the birth date, the note and the declarations
 * are left for the owner to add on purpose: a lost printed card should not
 * name its owner unless they chose that.
 */
export const DEFAULT_LINK_FIELDS: readonly EmergencyCardField[] = [
  "BLOOD_TYPE",
  "ALLERGIES",
  "CONDITIONS",
  "MEDICATIONS",
  "PREGNANCY",
  "IMPLANTS",
  "CONTACTS",
];

/**
 * What an Apple Wallet pass ticks first (v1.50): the link's items and the
 * name, which is the pass's title. The owner can untick it.
 */
export const DEFAULT_WALLET_FIELDS: readonly EmergencyCardField[] = [
  "NAME",
  ...DEFAULT_LINK_FIELDS,
];

/** Longest expiry a link may be given, in days. */
export const EMERGENCY_LINK_MAX_DAYS = 3660;

/** The ticked items in the card's reading order, each once. */
export function normaliseFields(
  fields: readonly EmergencyCardField[],
): EmergencyCardField[] {
  const picked = new Set(fields);
  return EMERGENCY_CARD_FIELDS.filter((f) => picked.has(f));
}
