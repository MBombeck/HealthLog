/**
 * A session's free text, cut to what its column holds: a reading's note to
 * the entry form's limit, a workout's title and note to the caps the backup
 * schema checks, so a stored row stays editable and a backup restores.
 */
import { describe, expect, it } from "vitest";

import { MEASUREMENT_NOTES_MAX_LENGTH } from "@/lib/measurements/notes-limit";
import { workoutBackupSchema } from "@/lib/export/workouts-backup-schema";
import { hcSessionNote } from "../mapper";
import { WORKOUT_NOTES_MAX, WORKOUT_TITLE_MAX, clipText } from "../sink";

describe("session text", () => {
  it("cuts a reading's note to the entry form's limit", () => {
    const note = hcSessionNote({
      title: "t".repeat(400),
      notes: "n".repeat(4000),
    });
    expect(note!.length).toBe(MEASUREMENT_NOTES_MAX_LENGTH);
    expect(hcSessionNote({ title: "Body scan", notes: " " })).toBe("Body scan");
    expect(hcSessionNote({})).toBeUndefined();
  });

  it("never cuts through a surrogate pair", () => {
    const text = "a".repeat(MEASUREMENT_NOTES_MAX_LENGTH - 1) + "😀b";
    const note = hcSessionNote({ title: text })!;
    expect(note.length).toBe(MEASUREMENT_NOTES_MAX_LENGTH - 1);
    expect(clipText("ab😀", 3)).toBe("ab");
    expect(clipText(null, 3)).toBeNull();
    expect(clipText(undefined, 3)).toBeUndefined();
  });

  it("cuts a workout's text to what the backup schema restores", () => {
    const title = clipText("t".repeat(900), WORKOUT_TITLE_MAX);
    const notes = clipText("n".repeat(9000), WORKOUT_NOTES_MAX);
    const parsed = workoutBackupSchema.safeParse({
      sportType: "running",
      startedAt: "2026-06-01T06:00:00.000Z",
      endedAt: "2026-06-01T06:30:00.000Z",
      durationSec: 1800,
      source: "HEALTH_CONNECT",
      title,
      notes,
    });
    expect(parsed.success).toBe(true);
    expect(
      workoutBackupSchema.safeParse({
        sportType: "running",
        startedAt: "2026-06-01T06:00:00.000Z",
        endedAt: "2026-06-01T06:30:00.000Z",
        durationSec: 1800,
        source: "HEALTH_CONNECT",
        title: "t".repeat(900),
      }).success,
    ).toBe(false);
  });
});
