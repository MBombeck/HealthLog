/**
 * The corrective retry prompt for a briefing reply that could not be stored:
 * not JSON, or with a `dailyBriefing` the card cannot render.
 *
 * It rides on the full first prompt, so the output format is already on the
 * page. It used to restate one of its own: seven top-level fields, five of
 * which no prompt asks for, and a ban on every other field, `dailyBriefing`
 * among them. A model that obeyed the correction left out the block it was
 * asked to repair. So the correction names what went wrong and points at the
 * one format there is.
 */
export function buildRetryCorrectionMessage(
  reason: string,
  details: string,
): string {
  return `
Your previous response could not be used.
Reason: ${reason}
Details: ${details.slice(0, 1024)}

Answer the request above again, complete. Return a single JSON object in
exactly the output format your instructions define, with the fields and
allowed values given there and no others. Do NOT include prose, markdown
fences, or commentary outside the JSON.

"dailyBriefing" is REQUIRED when the snapshot carries signalsOfDay; without
them it may be left out. Leave out any row or optional field you cannot ground
in the snapshot rather than inventing a value.
`;
}
