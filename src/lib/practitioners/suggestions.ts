/**
 * What the add-doctor form offers back: the practices and specialties the
 * record's own address book already holds.
 *
 * Folded here, after the decrypt, rather than in the client, so every client
 * reads the same answer: a practice is the same practice however it was cased
 * or spaced, and its address and phone come from the newest entry that has
 * them. An entry saved under its name alone (a clinic with no one named, the
 * practice field left empty) counts as a practice when it has an address.
 * Read over the record's own live rows, newest first, bounded on both ends.
 *
 * The caller's own rows come first; after them, the rows of the records the
 * caller may read the address book of through a share (`sharedUserIds`, from
 * `readableGrants`), folded into the same lists. A shared practice the
 * caller already has adds nothing but a field the caller's entry left empty.
 * `sharedFrom` names the shared records whose rows put something into the
 * answer, for the owners' access trail.
 */
import type { PrismaClient } from "@/generated/prisma/client";

import { readPractitionerContact } from "./dto";
import { lowerForMatch } from "@/lib/i18n/turkish-i";

/** Rows read; the newest win, so an old typo drops off rather than a new entry. */
export const SUGGESTION_SCAN_ROWS = 500;
/** Entries returned per list. */
export const SUGGESTION_LIMIT = 50;

export interface PracticeSuggestion {
  practice: string;
  location: string | null;
  phone: string | null;
}

export interface PractitionerSuggestionsDTO {
  practices: PracticeSuggestion[];
  specialties: string[];
}

const fold = (value: string) =>
  lowerForMatch(value.trim().replace(/\s+/g, " "));

const SUGGESTION_SELECT = {
  userId: true,
  name: true,
  practice: true,
  specialty: true,
  location: true,
  locationEncrypted: true,
  phone: true,
  phoneEncrypted: true,
} as const;

export async function loadPractitionerSuggestions(
  prisma: Pick<PrismaClient, "practitioner">,
  userId: string,
  sharedUserIds: readonly string[] = [],
): Promise<{ body: PractitionerSuggestionsDTO; sharedFrom: string[] }> {
  const scan = (where: { userId: string | { in: string[] } }) =>
    prisma.practitioner.findMany({
      where: { ...where, deletedAt: null },
      select: SUGGESTION_SELECT,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: SUGGESTION_SCAN_ROWS,
    });
  const own = await scan({ userId });
  const shared =
    sharedUserIds.length > 0
      ? await scan({ userId: { in: [...sharedUserIds] } })
      : [];
  const rows = [...own, ...shared];

  const practices = new Map<string, PracticeSuggestion>();
  const specialties = new Map<string, string>();
  const sharedFrom = new Set<string>();

  for (const row of rows) {
    let used = false;
    const location = readPractitionerContact(
      row.locationEncrypted,
      row.location,
      "location",
    );
    const practice =
      row.practice?.trim() || (location ? row.name.trim() : undefined);
    if (practice) {
      const key = fold(practice);
      let entry = practices.get(key);
      if (!entry && practices.size < SUGGESTION_LIMIT) {
        entry = { practice, location: null, phone: null };
        practices.set(key, entry);
        used = true;
      }
      // A field the newest entry left empty is taken from an older one.
      if (entry && !entry.location && location) {
        entry.location = location;
        used = true;
      }
      if (entry && !entry.phone) {
        entry.phone = readPractitionerContact(
          row.phoneEncrypted,
          row.phone,
          "phone",
        );
        if (entry.phone) used = true;
      }
    }
    const specialty = row.specialty?.trim();
    if (specialty && specialties.size < SUGGESTION_LIMIT) {
      const key = fold(specialty);
      if (!specialties.has(key)) {
        specialties.set(key, specialty);
        used = true;
      }
    }
    if (used && row.userId !== userId) sharedFrom.add(row.userId);
  }

  return {
    body: {
      practices: [...practices.values()],
      specialties: [...specialties.values()],
    },
    sharedFrom: [...sharedFrom],
  };
}
