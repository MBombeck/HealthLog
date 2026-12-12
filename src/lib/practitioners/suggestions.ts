/**
 * What the add-doctor form offers back: the practices and specialties the
 * record's own address book already holds.
 *
 * Folded here, after the decrypt, rather than in the client, so every client
 * reads the same answer: a practice is the same practice however it was cased
 * or spaced, and its address and phone come from the newest entry that has
 * them. An entry saved under its name alone (a clinic with no one named, the
 * practice field left empty) counts as a practice when it has an address.
 * Read over the record's own live rows only, newest first, bounded on both
 * ends.
 */
import type { PrismaClient } from "@/generated/prisma/client";

import { readPractitionerContact } from "./dto";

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

const fold = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

export async function loadPractitionerSuggestions(
  prisma: Pick<PrismaClient, "practitioner">,
  userId: string,
): Promise<PractitionerSuggestionsDTO> {
  const rows = await prisma.practitioner.findMany({
    where: { userId, deletedAt: null },
    select: {
      name: true,
      practice: true,
      specialty: true,
      location: true,
      locationEncrypted: true,
      phone: true,
      phoneEncrypted: true,
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: SUGGESTION_SCAN_ROWS,
  });

  const practices = new Map<string, PracticeSuggestion>();
  const specialties = new Map<string, string>();

  for (const row of rows) {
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
      }
      // A field the newest entry left empty is taken from an older one.
      if (entry && !entry.location) entry.location = location;
      if (entry && !entry.phone) {
        entry.phone = readPractitionerContact(
          row.phoneEncrypted,
          row.phone,
          "phone",
        );
      }
    }
    const specialty = row.specialty?.trim();
    if (specialty && specialties.size < SUGGESTION_LIMIT) {
      const key = fold(specialty);
      if (!specialties.has(key)) specialties.set(key, specialty);
    }
  }

  return {
    practices: [...practices.values()],
    specialties: [...specialties.values()],
  };
}
