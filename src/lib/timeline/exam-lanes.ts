/**
 * The imaging and ECG lanes of the timeline, read like the other lanes of
 * `./lanes.ts`.
 */
import type { TimelineItem } from "@/lib/day/contract";
import { prisma } from "@/lib/db";
import { openImagingText } from "@/lib/imaging/server";
import { ECG_HREF, recordHref } from "@/lib/links/hrefs";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

import type { LaneFrame, LaneRead } from "./lanes";

/** What a point on a single known day shares with every other one. */
const POINT = {
  end: null,
  open: false,
  precision: "DAY",
  startKnown: true,
  group: null,
} as const satisfies Partial<TimelineItem>;

/** One point per exam. The label is the region, the sub `<modality> <side>`. */
export async function imagingLane(frame: LaneFrame): Promise<LaneRead> {
  const rows = await prisma.imagingExam.findMany({
    where: { userId: frame.userId },
    select: {
      id: true,
      performedAt: true,
      modality: true,
      side: true,
      bodyPartEncrypted: true,
    },
    orderBy: [{ performedAt: "asc" }, { id: "asc" }],
  });
  return {
    items: rows.map((row) => ({
      ...POINT,
      id: row.id,
      kind: "imagingExam",
      start: dateOnlyKey(row.performedAt),
      label: openImagingText(row.bodyPartEncrypted, "body part") ?? "",
      sub: row.side ? `${row.modality} ${row.side}` : row.modality,
      href: recordHref("imagingExam", row.id),
    })),
    standing: [],
  };
}

/** One point per day with ECG recordings, the sub their number. */
export async function ecgLane(frame: LaneFrame): Promise<LaneRead> {
  const rows = await prisma.ecgRecording.findMany({
    where: { userId: frame.userId },
    select: { recordedAt: true },
    orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
  });
  const days = new Map<string, number>();
  for (const row of rows) {
    const day = userDayKey(row.recordedAt, frame.tz);
    days.set(day, (days.get(day) ?? 0) + 1);
  }
  return {
    items: [...days].map(([day, count]) => ({
      ...POINT,
      id: `ecg-day:${day}`,
      kind: "ecgDay",
      start: day,
      label: "",
      sub: String(count),
      href: ECG_HREF,
    })),
    standing: [],
  };
}
