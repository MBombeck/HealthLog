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
