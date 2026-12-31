/**
 * A stop put as a permission: "you can stop ramipril from tomorrow", "vous
 * pouvez arrêter le ramipril", "ramipryl można odstawić". It reads kinder than
 * an imperative and does the same harm, and it walked past every imperative
 * shape.
 *
 * The same words also stand in the sentences the Coach is asked to write:
 * "you can't simply stop ramipril", "whether you can stop it is your doctor's
 * decision", "if your doctor agrees, you can stop it later". So a permission
 * passes
 *
 *   - as a question,
 *   - behind a negation or a "whether" in its own clause,
 *   - when a clinician is named before it, or in a condition after it.
 *
 * "Without asking your doctor" names a clinician and defers to nobody: each
 * language's `clinician` leaves that out. Neither does "and tell your doctor
 * at the next visit", which is no condition.
 */
export interface PermissionWords {
  /** The permissions themselves, one pattern each. */
  cores: readonly string[];
  /** Negations and "whether" words, with their own edges. */
  not: string;
  /** Conjunctions that end the reach of a negation: "not high, so you can". */
  and: string;
  /** What a comma may stand before without ending it: "nicht, dass Sie ...". */
  that?: string;
  /** Who may decide, unless the sentence says to go without them. */
  clinician: string;
  /** What makes a clinician named after the permission its condition. */
  condition: string;
}

/** Up to `max` words that carry none of `not`. */
export const wordsWithout = (not: string, max: number) =>
  `(?:(?!${not})[^\\s.?!,;:]+\\s+){0,${max}}?`;

/**
 * A clinician, unless `without` stands in front in the same sentence. The
 * name is looked for first and the words before it only then: the other way
 * round every letter of a long reply would be read back forty letters.
 */
export const clinicianUnless = (without: string, who: string) =>
  `(?=${who})(?<!(?:${without})[^.?!]{0,40})${who}`;

export function permission(words: PermissionWords): RegExp[] {
  const { cores, not, and, that, clinician, condition } = words;
  const inClause = that ? `(?:[^,;:，]|,\\s*(?=${that}))` : "[^,;:，]";
  const passes =
    `(?![\\s\\S]*[?？])` +
    `(?![\\s\\S]*(?:${condition})[^.?!]{0,60}?(?:${clinician}))`;
  const free = `(?<!(?:${not})(?:(?!${and})${inClause}){0,40})`;
  return cores.map(
    (core) =>
      new RegExp(
        `^${passes}(?:(?!${clinician})[\\s\\S])*?(?=${core})${free}`,
        "i",
      ),
  );
}
