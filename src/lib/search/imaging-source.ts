/**
 * Imaging exams (#1672) in the record search: what one exam row offers the
 * matcher. The modality, the body part with its side, the clinic, the
 * requesting doctor and the conclusion. Everything but the modality and the
 * side is sealed, so `search-records.ts` reads the rows newest first and they
 * are opened here like a note. The modality matches by its name in the
 * display language and in English, so "Ressonância" and "MRI" both find an
 * MRI.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { imagingRegionLabel } from "@/lib/imaging/labels";
import { recordHref } from "@/lib/links/hrefs";
import { dateOnlyKey } from "@/lib/tz/date-only";

import { WEIGHT, type SearchCandidate } from "./match";

export const IMAGING_SEARCH_SELECT = {
  id: true,
  modality: true,
  side: true,
  performedAt: true,
  bodyPartEncrypted: true,
  facilityEncrypted: true,
  requestingDoctorEncrypted: true,
  conclusionEncrypted: true,
} as const satisfies Prisma.ImagingExamSelect;

type ImagingSearchRow = Prisma.ImagingExamGetPayload<{
  select: typeof IMAGING_SEARCH_SELECT;
}>;

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** The two translators an exam is named with, built once per search. */
export function imagingSearchLabels(display: Locale): {
  t: Translate;
  english: Translate;
} {
  return {
    t: getServerTranslator(display).t,
    english: getServerTranslator("en").t,
  };
}

/** One exam as a search candidate; whether it is a hit is the caller's. */
export function imagingCandidate(
  row: ImagingSearchRow,
  { t, english }: { t: Translate; english: Translate },
  open: (value: Uint8Array | null) => string | null,
): SearchCandidate {
  const modality = t(`imaging.modality.${row.modality}`);
  const region = imagingRegionLabel(t, open(row.bodyPartEncrypted), row.side);
  const conclusion = open(row.conclusionEncrypted);
  const title = region ? `${modality}, ${region}` : modality;
  const path = recordHref("imagingExam", row.id);
  const context = [
    open(row.facilityEncrypted),
    open(row.requestingDoctorEncrypted),
  ].filter((value): value is string => value !== null);
  return {
    id: `imaging:${row.id}`,
    title,
    url: path,
    kindOrder: 0,
    date: row.performedAt.getTime(),
    fields: [
      { text: title, weight: WEIGHT.primary },
      {
        text: english(`imaging.modality.${row.modality}`),
        weight: WEIGHT.secondary,
      },
      ...context.map((text) => ({ text, weight: WEIGHT.secondary })),
      ...(conclusion
        ? [{ text: conclusion, weight: WEIGHT.tertiary, body: true }]
        : []),
    ],
    hit: {
      kind: "imaging",
      recordId: row.id,
      title,
      context,
      day: dateOnlyKey(row.performedAt),
      path,
    },
  };
}
