/**
 * The imaging and ECG sections of a day (`imaging` and `ecg` in
 * `DAY_SECTION_KEYS`), read like the other record sections of `./records.ts`.
 */
import { prisma } from "@/lib/db";
import { openImagingText } from "@/lib/imaging/server";
import { ECG_HREF, recordHref } from "@/lib/links/hrefs";
import { dateOnlyWindow } from "@/lib/tz/date-only";

import type { DayEvent } from "./contract";
import type { DayFrame, SectionPart } from "./records";

/**
 * The imaging exams of that day, each on the date only: a report carries no
 * time. The region is the person's own words; the modality and the side go as
 * codes and are worded by the reader's language.
 */
export async function imagingPart(frame: DayFrame): Promise<SectionPart> {
  const rows = await prisma.imagingExam.findMany({
    where: { userId: frame.userId, performedAt: dateOnlyWindow(frame.day) },
    select: {
      id: true,
      modality: true,
      side: true,
      bodyPartEncrypted: true,
      conclusionEncrypted: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return {
    running: [],
    events: rows.map((row): DayEvent => ({
      docs: [],
      at: null,
      kind: "imagingExam",
      section: "imaging",
      id: row.id,
      title: openImagingText(row.bodyPartEncrypted, "body part") ?? "",
      meta: row.side ? `${row.modality} ${row.side}` : row.modality,
      note: openImagingText(row.conclusionEncrypted, "conclusion"),
      href: recordHref("imagingExam", row.id),
    })),
  };
}

/**
 * The ECG recordings of that day with the result the device reported, never
 * one of HealthLog's own. The strip itself is not read.
 */
export async function ecgPart(frame: DayFrame): Promise<SectionPart> {
  const rows = await prisma.ecgRecording.findMany({
    where: {
      userId: frame.userId,
      recordedAt: { gte: frame.dayStart, lt: frame.dayEnd },
    },
    select: {
      id: true,
      recordedAt: true,
      rhythmClassification: true,
      averageHeartRate: true,
    },
    orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
  });
  return {
    running: [],
    events: rows.map((row): DayEvent => ({
      docs: [],
      note: null,
      at: row.recordedAt.toISOString(),
      kind: "ecgRecording",
      section: "ecg",
      id: row.id,
      title: "",
      meta: `${row.rhythmClassification ?? "NONE"} ${row.averageHeartRate ?? ""}`.trim(),
      href: ECG_HREF,
    })),
  };
}
