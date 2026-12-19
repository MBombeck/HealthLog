"use client";

/**
 * One visit, as a row in the list.
 *
 * The date, the practice, the reason and the outcome are what the person wrote,
 * so all of them are `text-foreground`; the counts and the relative distance are meta and
 * muted. Status is carried by the SECTION rather than repeated on every card —
 * a card in the upcoming list is planned by construction, and a badge saying so
 * on every row is noise that hides the two rows where the status is a surprise.
 * A cancelled or missed visit is the exception and says so, because those are
 * the ones a person is scanning for.
 */
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  CalendarClock,
  ChevronDown,
  FileText,
  FlaskConical,
  Stethoscope,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type { Encounter } from "@/hooks/use-encounters";
import type { EncounterKind, EncounterStatus } from "@/generated/prisma/client";
import {
  bodySiteText,
  encounterKindText,
  encounterStatusText,
} from "./encounter-labels";
import { TileHeader } from "@/components/insights/tile-header";
import { sessionText } from "./treatment-series-labels";
import { cn } from "@/lib/utils";

/** The two statuses worth calling out on a row; the rest the section implies. */
function isNoteworthy(status: EncounterStatus): boolean {
  return status === "CANCELLED" || status === "NO_SHOW";
}

export function VisitCard({
  encounter,
  onOpen,
}: {
  encounter: Encounter;
  /**
   * Opens the edit sheet. Omitted when the caller may not change the visit —
   * `PATCH` and `DELETE /api/encounters/{id}` are both `("manage", "profile")`,
   * so a READ or WRITE delegate gets the card as a card and not as a button.
   * A row that reads as tappable and answers 403 is the affordance saying
   * something about the grant that is not true.
   */
  onOpen?: (encounter: Encounter) => void;
}) {
  const { t } = useTranslations();
  const format = useFormatters();

  const counts = [
    {
      icon: FileText,
      n: encounter.links?.documents.length ?? 0,
      label: t("encounters.card.documentCount"),
    },
    {
      icon: FlaskConical,
      n: encounter.links?.labResults.length ?? 0,
      label: t("encounters.card.labCount"),
    },
    {
      icon: Stethoscope,
      n: encounter.links?.conditions.length ?? 0,
      label: t("encounters.card.conditionCount"),
    },
  ].filter((entry) => entry.n > 0);

  // The practice, or the kind when there is none. A visit with neither is not
  // nameless — the kind always resolves, because it defaults to one.
  //
  // A procedure leads with what was done instead: in a surgical history the
  // operation is the thing being scanned for, and a column of rows headed
  // "Procedure or surgery" beside a badge saying the same would say nothing.
  // The practice then moves to its own line, still foreground.
  const isProcedure = encounter.kind === "PROCEDURE";
  const procedureHeading = isProcedure ? encounter.reason : null;
  const heading =
    procedureHeading ??
    encounter.practitioner?.name ??
    encounterKindText(t, encounter.kind as EncounterKind);
  const reasonLine = procedureHeading ? null : encounter.reason;
  const practiceLine = procedureHeading
    ? (encounter.practitioner?.name ?? null)
    : null;
  // Where on the body, with the side — what the person wrote, so foreground.
  const site = bodySiteText(t, encounter.bodySite, encounter.laterality);
  // The two notes, clamped to three lines with a way to the rest (`NoteCut`).
  const reasonRef = useRef<HTMLParagraphElement | null>(null);
  const outcomeRef = useRef<HTMLElement | null>(null);
  const reasonId = useId();
  const outcomeId = useId();
  const [notesOpen, setNotesOpen] = useState(false);
  const notesCut = useNoteCut(
    reasonRef,
    outcomeRef,
    notesOpen,
    `${reasonLine ?? ""}\u0000${encounter.outcome ?? ""}`,
  );
  const clampClass = notesOpen ? undefined : "line-clamp-3";
  const notesControls = [
    reasonLine ? reasonId : null,
    encounter.outcome ? outcomeId : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Card
      data-slot="visit-card"
      data-encounter-id={encounter.id}
      density="compact"
    >
      <CardContent className="space-y-2">
        <Body onOpen={onOpen} encounter={encounter}>
          <TileHeader
            size="sm"
            icon={CalendarClock}
            title={heading}
            right={
              <Badge variant="outline" className="shrink-0">
                {encounterKindText(t, encounter.kind as EncounterKind)}
              </Badge>
            }
          />
          <p className="text-muted-foreground text-xs">
            {format.dateTime(encounter.occurredAt)}
          </p>

          {/* Reason and outcome are notes the person wrote, often a list of
              questions before the visit or what was said after it. The list
              shows each with its line breaks, up to three lines, so the cards
              keep a calm height; a cut note opens in place (`NotesToggle`). */}
          {reasonLine ? (
            <p
              ref={reasonRef}
              id={reasonId}
              className={cn(
                "text-foreground text-sm break-words whitespace-pre-wrap",
                clampClass,
              )}
              data-slot="visit-card-reason"
            >
              {reasonLine}
            </p>
          ) : null}

          {site ? (
            <p
              className="text-foreground line-clamp-1 text-sm"
              data-slot="visit-card-body-site"
            >
              {site}
            </p>
          ) : null}

          {encounter.series ? (
            <p
              className="text-foreground line-clamp-1 text-sm"
              data-slot="visit-card-series"
            >
              {[
                encounter.series.title,
                encounter.series.sessionNumber
                  ? sessionText(
                      t,
                      encounter.series.sessionNumber,
                      encounter.series.plannedSessions,
                    )
                  : null,
              ]
                .filter(Boolean)
                .join(", ")}
            </p>
          ) : null}

          {practiceLine ? (
            <p className="text-foreground line-clamp-1 text-sm">
              {practiceLine}
            </p>
          ) : null}

          {encounter.outcome ? (
            <dl data-slot="visit-card-outcome">
              <dt className="text-muted-foreground text-xs font-medium">
                {t("encounters.form.outcome")}
              </dt>
              <dd
                ref={outcomeRef}
                id={outcomeId}
                className={cn(
                  "text-foreground text-sm break-words whitespace-pre-wrap",
                  clampClass,
                )}
              >
                {encounter.outcome}
              </dd>
            </dl>
          ) : null}

          {isNoteworthy(encounter.status as EncounterStatus) ||
          counts.length ? (
            <div className="flex flex-wrap items-center gap-3">
              {isNoteworthy(encounter.status as EncounterStatus) ? (
                <span className="text-muted-foreground text-xs">
                  {encounterStatusText(t, encounter.status as EncounterStatus)}
                </span>
              ) : null}
              {counts.map(({ icon: Icon, n, label }) => (
                <span
                  key={label}
                  className="text-muted-foreground flex items-center gap-1 text-xs tabular-nums"
                  aria-label={`${n} ${label}`}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {n}
                </span>
              ))}
            </div>
          ) : null}
        </Body>
        {notesCut || notesOpen ? (
          <NotesToggle
            open={notesOpen}
            controls={notesControls}
            onToggle={() => setNotesOpen((open) => !open)}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * Opens a cut note in place and closes it again, under the card. Its row is
 * as tall as the icon; the button's own hit area overflows it, so the card
 * grows by the icon and not by a button-high strip.
 */
function NotesToggle({
  open,
  controls,
  onToggle,
}: {
  open: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const { t } = useTranslations();
  return (
    <div className="flex h-4 items-center justify-end">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-slot="visit-card-notes-toggle"
        aria-expanded={open}
        aria-controls={controls}
        aria-label={t("encounters.card.showFullNotes")}
        onClick={onToggle}
      >
        <ChevronDown
          aria-hidden
          className={cn("size-4 transition-transform", open && "rotate-180")}
        />
      </Button>
    </div>
  );
}

/**
 * Whether either note is cut by its three-line clamp.
 *
 * A layout fact, measured after layout and again when a note changes size.
 * The toggle is offered only while a note is cut or the notes are open, so a
 * short note gets no control. It sits outside the card's open button, so it
 * is the same control for someone who may edit the visit and for a delegate
 * who may only read it, who has no sheet to open.
 */
function useNoteCut(
  reasonRef: RefObject<HTMLElement | null>,
  outcomeRef: RefObject<HTMLElement | null>,
  open: boolean,
  text: string,
): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    if (open) return;
    const els = [reasonRef.current, outcomeRef.current].filter(
      (el): el is HTMLElement => el !== null,
    );
    const measure = () =>
      setCut(els.some((el) => el.scrollHeight > el.clientHeight + 1));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const el of els) observer.observe(el);
    return () => observer.disconnect();
  }, [reasonRef, outcomeRef, open, text]);
  return cut;
}

/**
 * The row's content, tappable or not.
 *
 * One element either way rather than two copies of the content: the read-only
 * form keeps the same spacing the button had, so a card that loses its edit
 * affordance does not also change shape.
 */
function Body({
  onOpen,
  encounter,
  children,
}: {
  onOpen?: (encounter: Encounter) => void;
  encounter: Encounter;
  children: React.ReactNode;
}) {
  if (!onOpen) return <div className="w-full space-y-2">{children}</div>;
  return (
    <button
      type="button"
      data-slot="visit-card-open"
      onClick={() => onOpen(encounter)}
      className="focus-visible:ring-ring/50 w-full space-y-2 text-left focus-visible:ring-[3px] focus-visible:outline-none"
    >
      {children}
    </button>
  );
}
