import { withUserRowLock } from "@/lib/user-row-lock";
import {
  DEFAULT_REMINDER_SUGGESTION_PREFS,
  parseCoachPrefs,
  type CoachReminderSuggestionPrefs,
} from "@/lib/validations/coach-prefs";

/**
 * Change what the Coach remembers about its cadence suggestions (the
 * cooldown, dismissals, the stop).
 *
 * The state lives inside the Coach preferences and the whole document is
 * written back, so it is read and written under the row lock: merged into an
 * earlier read, the write would put back preferences saved from another tab
 * or device in between, a metric the person has just deselected included.
 */
export function patchReminderSuggestionPrefs(
  userId: string,
  patch: (
    current: CoachReminderSuggestionPrefs,
  ) => Partial<CoachReminderSuggestionPrefs>,
): Promise<void> {
  return withUserRowLock(userId, async (tx) => {
    const stored = await tx.user.findUnique({
      where: { id: userId },
      select: { coachPrefsJson: true },
    });
    const prefs = parseCoachPrefs(stored?.coachPrefsJson);
    const current =
      prefs.reminderSuggestions ?? DEFAULT_REMINDER_SUGGESTION_PREFS;
    await tx.user.update({
      where: { id: userId },
      data: {
        coachPrefsJson: {
          ...prefs,
          reminderSuggestions: { ...current, ...patch(current) },
        },
      },
    });
  });
}
