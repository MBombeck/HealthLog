import type { Rule } from "./shared";
import { ABOUT_A_TREATMENT } from "./stop-forms";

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
  /** Cores of `stop-forms.ts`, which stand down beside its harmless words. */
  treatments?: readonly string[];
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

/**
 * The conditions around a permission are the same for every core of a
 * language, so each is one pattern, tested once, and none is written into the
 * cores: thirty copies of them took more machine code than all other banks.
 */
export function permission(words: PermissionWords): Rule[] {
  const { cores, treatments, not, and, that, clinician, condition } = words;
  const inClause = that ? `(?:[^,;:，]|,\\s*(?=${that}))` : "[^,;:，]";
  const decides = new RegExp(
    `[?？]|(?:${condition})[^.?!]{0,60}?(?:${clinician})`,
    "i",
  );
  const who = new RegExp(clinician, "i");
  const free = new RegExp(
    `(?<!(?:${not})(?:(?!${and})${inClause}){0,40})`,
    "iy",
  );

  /** How far into the sentence a core may begin: up to the clinician. */
  let last = { text: "", reach: -1 };
  const reachIn = (text: string): number => {
    if (last.text !== text) {
      const named = text.search(who);
      const end = named < 0 ? text.length : named;
      last = { text, reach: decides.test(text) ? -1 : end };
    }
    return last.reach;
  };

  const rule = (core: string, about?: RegExp): Rule => {
    const pattern = new RegExp(core, "gi");
    return {
      source: core,
      test(text) {
        const reach = reachIn(text);
        pattern.lastIndex = 0;
        for (
          let found = reach < 0 ? null : pattern.exec(text);
          found && found.index <= reach;
          found = pattern.exec(text)
        ) {
          if (standsAt(free, text, found.index)) {
            if (!about || standsAt(about, text, found.index)) return true;
          }
          pattern.lastIndex = found.index + 1;
        }
        return false;
      },
    };
  };
  return [
    ...(treatments ?? []).map((core) => rule(core, ABOUT_A_TREATMENT)),
    ...cores.map((core) => rule(core)),
  ];
}

const standsAt = (sticky: RegExp, text: string, at: number): boolean => {
  sticky.lastIndex = at;
  return sticky.test(text);
};
