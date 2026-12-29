/**
 * The passage of a prompt from `from` up to `until` (or to its end), for a
 * prompt that has to carry the same rules word for word. Throws when a marker
 * is gone, so a reworded heading fails the first call instead of silently
 * dropping a rule.
 */
export function promptExcerpt(
  prompt: string,
  from: string,
  until?: string,
): string {
  const start = prompt.indexOf(from);
  const end =
    until === undefined ? prompt.length : prompt.indexOf(until, start);
  if (start < 0 || end < 0) {
    throw new Error(`Prompt passage not found: ${start < 0 ? from : until}`);
  }
  return prompt.slice(start, end).trim();
}

/**
 * The English rules the French, Spanish, Italian and Polish matrices lack:
 * what the signals of the day are, and that an ECG is quoted, never read.
 * They ride along in English like the shared contracts in the native body.
 */
export function insightRulesBeyondTheMatrix(englishPrompt: string): string {
  return [
    "FURTHER RULES — these bind like the ground rules above",
    promptExcerpt(
      englishPrompt,
      "- signalsOfDay: 0-3 present-focused signals",
      "- keyFindings:",
    ),
    promptExcerpt(
      englishPrompt,
      "14. ECG recordings are DEVICE-VERDICT ONLY.",
      "GUIDELINE TARGETS",
    ),
  ].join("\n\n");
}
