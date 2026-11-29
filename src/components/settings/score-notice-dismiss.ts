/**
 * Mark a health score notice as read inside a cached `/api/analytics`
 * payload, so the notice disappears at once while the server records the
 * dismissal. Returns the payload unchanged when it carries no such notice.
 */
export function markAlgorithmNoticeDismissed(
  payload: unknown,
  itemKey: string,
): unknown {
  return markNoticeDismissed(payload, "algorithmNotice", itemKey);
}

/**
 * The same patch for the composition note.
 *
 * Its own entry point rather than a loop over both fields: dismissing one
 * notice must never flip the other, and the two keys live in different
 * namespaces precisely so they cannot be confused. A shared walker that
 * matched "whichever notice carries this key" would work today and would
 * quietly do the wrong thing the day the two namespaces collide.
 */
export function markCompositionNoticeDismissed(
  payload: unknown,
  itemKey: string,
): unknown {
  return markNoticeDismissed(payload, "compositionNotice", itemKey);
}

function markNoticeDismissed(
  payload: unknown,
  field: "algorithmNotice" | "compositionNotice",
  itemKey: string,
): unknown {
  if (!payload || typeof payload !== "object" || !("healthScore" in payload)) {
    return payload;
  }
  const healthScore = payload.healthScore;
  if (
    !healthScore ||
    typeof healthScore !== "object" ||
    !(field in healthScore)
  ) {
    return payload;
  }
  const notice = (healthScore as Record<string, unknown>)[field];
  if (
    !notice ||
    typeof notice !== "object" ||
    !("itemKey" in notice) ||
    notice.itemKey !== itemKey
  ) {
    return payload;
  }
  return {
    ...payload,
    healthScore: {
      ...healthScore,
      [field]: { ...notice, dismissed: true },
    },
  };
}
