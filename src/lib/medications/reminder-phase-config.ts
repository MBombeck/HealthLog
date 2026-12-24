/**
 * The person's reminder timing for one medication and its default, read by
 * the reminder worker, the settings route and the settings sheet.
 *
 * It says when a reminder comes. Whether a dose is overdue or missed is the
 * dose's resolved state (`dose-state/resolve.ts`), which no value here moves.
 */
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";

export type PhaseMode = "MINUTES" | "PERCENT";

export interface PhaseConfig {
  greenValue: number;
  greenMode: PhaseMode;
  yellowValue: number;
  yellowMode: PhaseMode;
  orangeValue: number;
  orangeMode: PhaseMode;
  redValue: number;
  redMode: PhaseMode;
}

export const DEFAULT_PHASE_CONFIG: PhaseConfig = {
  greenValue: 60,
  greenMode: "MINUTES",
  yellowValue: 30,
  yellowMode: "MINUTES",
  orangeValue: 0,
  orangeMode: "MINUTES",
  // When a daily dose on the default windows is missed. A dose whose window
  // the next one cuts short is missed before that, and reminded at this point.
  redValue: DOSE_WINDOW_DEFAULTS.dailyOverdueMinutes,
  redMode: "MINUTES",
};
