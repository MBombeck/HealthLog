/**
 * The password estimator's feedback in the reader's language.
 *
 * The library only emits English sentences; the bundles carry each one under
 * `auth.passwordFeedback`. Used by the strength meter and by the server's
 * `checkPasswordStrength`.
 */

/**
 * How much of a password the strength estimator reads: the meter sends at
 * most this many characters, and the server scores at most this many on
 * every path, meter and submit alike (`src/lib/auth/password.ts`).
 *
 * zxcvbn's matching grows with the square of the length times the number of
 * l33t substitutions it tries, and it runs on the request thread: 256
 * characters cost seconds of CPU per call. A password whose first 32
 * characters are hard to guess is strong whatever follows; a long one whose
 * first 32 are easy reads weaker than it is, which errs on the safe side.
 */
export const PASSWORD_STRENGTH_MAX_LENGTH = 32;

/** The estimator's sentences and where the bundles word them. */
const FEEDBACK_KEYS: Readonly<Record<string, string>> = {
  "Straight rows of keys are easy to guess":
    "auth.passwordFeedback.straightRows",
  "Short keyboard patterns are easy to guess":
    "auth.passwordFeedback.shortPatterns",
  'Repeats like "aaa" are easy to guess': "auth.passwordFeedback.repeatsOne",
  'Repeats like "abcabcabc" are only slightly harder to guess than "abc"':
    "auth.passwordFeedback.repeatsGroup",
  "Sequences like abc or 6543 are easy to guess":
    "auth.passwordFeedback.sequences",
  "Recent years are easy to guess": "auth.passwordFeedback.recentYears",
  "Dates are often easy to guess": "auth.passwordFeedback.dates",
  "This is a top-10 common password": "auth.passwordFeedback.top10",
  "This is a top-100 common password": "auth.passwordFeedback.top100",
  "This is a very common password": "auth.passwordFeedback.veryCommon",
  "This is similar to a commonly used password":
    "auth.passwordFeedback.similarToCommon",
  "A word by itself is easy to guess": "auth.passwordFeedback.singleWord",
  "Names and surnames by themselves are easy to guess":
    "auth.passwordFeedback.namesAlone",
  "Common names and surnames are easy to guess":
    "auth.passwordFeedback.commonNames",
  "Use a few words, avoid common phrases": "auth.passwordFeedback.fewWords",
  "No need for symbols, digits, or uppercase letters":
    "auth.passwordFeedback.noSymbolsNeeded",
  "Add another word or two. Uncommon words are better.":
    "auth.passwordFeedback.anotherWord",
  "Use a longer keyboard pattern with more turns":
    "auth.passwordFeedback.longerPattern",
  "Avoid repeated words and characters": "auth.passwordFeedback.avoidRepeats",
  "Avoid sequences": "auth.passwordFeedback.avoidSequences",
  "Avoid recent years": "auth.passwordFeedback.avoidRecentYears",
  "Avoid years that are associated with you":
    "auth.passwordFeedback.avoidYourYears",
  "Avoid dates and years that are associated with you":
    "auth.passwordFeedback.avoidYourDates",
  "Capitalization doesn't help very much":
    "auth.passwordFeedback.capitalization",
  "All-uppercase is almost as easy to guess as all-lowercase":
    "auth.passwordFeedback.allUppercase",
  "Reversed words aren't much harder to guess":
    "auth.passwordFeedback.reversed",
  "Predictable substitutions like '@' instead of 'a' don't help very much":
    "auth.passwordFeedback.substitutions",
};

/** One sentence of the estimator, in the language `t` speaks. */
export function translatePasswordFeedback(
  text: string,
  t: (key: string) => string,
): string {
  const key = FEEDBACK_KEYS[text];
  return key ? t(key) : text;
}
