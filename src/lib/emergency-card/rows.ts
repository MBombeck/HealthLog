/**
 * The emergency card's rows (v1.49): each asked-for item as a label and its
 * lines, in the card's reading order. One wording for every rendering: the
 * phone view, the read-only link, the offline copy and the wallet card.
 *
 * Only items the card was asked for appear. An item asked for that holds
 * nothing reads "Not recorded", so a responder can tell an empty answer from
 * a question the owner chose not to share. A stored text that could not be
 * read says that instead: it is there, and "not recorded" would deny it.
 */
import type { Locale } from "@/lib/i18n/config";
import { formatDose } from "@/lib/medications/format-dose";

import type { EmergencyCardAllergy, EmergencyCardView } from "./card-data";
import type { EmergencyCardTargets } from "./edit-targets";
import { phoneSegments } from "./phone-numbers";

export type Translate = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

export function formatCardDay(locale: string, day: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(new Date(`${day}T12:00:00Z`));
  } catch {
    return day;
  }
}

/**
 * "Penicillin (severe): Hives": the substance first, the grade as a quiet
 * lower-case aside, the reaction after a colon. A grade in capitals in the
 * middle of a comma list read as a second substance.
 */
function allergyLine(
  t: Translate,
  locale: string,
  a: EmergencyCardAllergy,
): string {
  const grade = a.severity
    ? ` (${t(`records.allergies.severity.${a.severity}`).toLocaleLowerCase(locale)})`
    : "";
  const reaction = a.reactionUnreadable
    ? t("doctorReport.emergency.unreadable")
    : a.reaction;
  return `${a.substance}${grade}${reaction ? `: ${reaction}` : ""}`;
}

/** The pregnancy line, in the card's words. */
export function pregnancyLine(
  t: Translate,
  locale: string,
  p: NonNullable<EmergencyCardView["pregnancy"]>,
): string {
  if (p.state === "PREGNANT") {
    const head =
      p.gestationalWeeks !== null
        ? t("emergencyCard.pregnantWeek", {
            weeks: p.gestationalWeeks,
            days: p.gestationalDays ?? 0,
          })
        : t("emergencyCard.pregnant");
    return p.dueDate
      ? `${head}. ${t("emergencyCard.dueDate", { date: formatCardDay(locale, p.dueDate) })}`
      : head;
  }
  return p.deliveryDate
    ? t("emergencyCard.postpartum", {
        date: formatCardDay(locale, p.deliveryDate),
        weeks: p.postpartumWeek ?? 0,
      })
    : t("emergencyCard.postpartumNoDate");
}

export type EmergencyCardRow = {
  key: string;
  label: string;
  lines: string[];
  emphasise: boolean;
  /** Nothing recorded: `lines` holds the one "Not recorded". */
  empty: boolean;
  /**
   * The owner's view only: where each line is edited, one per line, null
   * where the owning surface is off. Absent on every other rendering.
   */
  hrefs?: Array<string | null>;
};

/**
 * A line cut into its plain text and the numbers to call. Only the contacts
 * hold any: a dose or a note beside a figure is never something to dial.
 */
export function cardLineSegments(
  row: EmergencyCardRow,
  line: string,
): ReturnType<typeof phoneSegments> {
  return row.key === "CONTACTS" && !row.empty
    ? phoneSegments(line)
    : [{ text: line }];
}

/**
 * The name as a title line, and the rest. A recorded name is the card's
 * title, above its rows; a name asked for but not recorded stays a row that
 * reads "Not recorded", like every other empty item.
 */
export function splitCardTitle(rows: EmergencyCardRow[]): {
  title: string | null;
  rows: EmergencyCardRow[];
} {
  const name = rows.find((r) => r.key === "NAME");
  // `emphasise` is set only on a row that holds a value.
  if (!name || !name.emphasise) return { title: null, rows };
  return { title: name.lines[0], rows: rows.filter((r) => r !== name) };
}

/** One item as label and lines, or null when the card was not asked for it. */
export function emergencyCardRows(
  view: EmergencyCardView,
  t: Translate,
  locale: string,
  targets?: EmergencyCardTargets,
): EmergencyCardRow[] {
  const none = t("records.emergency.notRecorded");
  const rows: EmergencyCardRow[] = [];
  /** A listed line's own record, else the item's surface. */
  const perLine: Partial<Record<string, ReadonlyArray<string | null>>> = {
    CONDITIONS: targets?.conditions,
    MEDICATIONS: targets?.medications,
  };
  const push = (
    key: string,
    label: string,
    lines: string[] | null,
    emphasise = false,
  ) => {
    const field = key as EmergencyCardView["fields"][number];
    if (!view.fields.includes(field)) {
      return;
    }
    const known = lines ?? [];
    const stored = view.unreadable?.includes(field)
      ? [...known, t("doctorReport.emergency.unreadable")]
      : known;
    const filled = stored.length > 0;
    const shown = filled ? stored : [none];
    rows.push({
      key,
      label,
      lines: shown,
      emphasise: emphasise && filled,
      empty: !filled,
      ...(targets
        ? {
            hrefs: shown.map((_, i) =>
              i < known.length && perLine[key]
                ? (perLine[key]![i] ?? null)
                : targets.fields[field],
            ),
          }
        : {}),
    });
  };
  push("NAME", t("emergencyCard.name"), view.name ? [view.name] : null, true);
  push(
    "BLOOD_TYPE",
    t("records.emergency.bloodType"),
    view.bloodType
      ? [t(`records.emergency.bloodTypeValues.${view.bloodType}`)]
      : null,
    true,
  );
  push(
    "ALLERGIES",
    t("emergencyCard.allergies"),
    view.allergies?.map((a) => allergyLine(t, locale, a)) ?? null,
    true,
  );
  push(
    "CONDITIONS",
    t("doctorReport.emergency.chronicConditions"),
    view.conditions,
  );
  push(
    "MEDICATIONS",
    t("doctorReport.emergency.activeMedications"),
    view.medications?.map((m) =>
      m.dose ? `${m.name} ${formatDose(m.dose, t, locale as Locale)}` : m.name,
    ) ?? null,
  );
  push(
    "PREGNANCY",
    t("emergencyCard.pregnancy"),
    view.pregnancy ? [pregnancyLine(t, locale, view.pregnancy)] : null,
    true,
  );
  push(
    "IMPLANTS",
    t("records.emergency.implants"),
    view.implants ? [view.implants] : null,
  );
  push(
    "CONTACTS",
    t("records.emergency.contacts"),
    view.contacts ? view.contacts.split("\n").filter(Boolean) : null,
    true,
  );
  push(
    "ADVANCE_DIRECTIVE",
    t("records.emergency.advanceDirective"),
    view.advanceDirective
      ? [t(`records.emergency.advanceDirectiveValues.${view.advanceDirective}`)]
      : null,
  );
  push(
    "ORGAN_DONOR",
    t("records.emergency.organDonor"),
    view.organDonor
      ? [t(`records.emergency.organDonorValues.${view.organDonor}`)]
      : null,
  );
  push("NOTE", t("records.emergency.note"), view.note ? [view.note] : null);
  push(
    "DATE_OF_BIRTH",
    t("emergencyCard.dateOfBirth"),
    view.dateOfBirth ? [formatCardDay(locale, view.dateOfBirth)] : null,
  );
  return rows;
}
