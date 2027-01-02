"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, QrCode } from "lucide-react";

import { PageFoot } from "@/components/layout/page-foot";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { PageHeader } from "@/components/ui/page-header";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { RowValue } from "@/components/ui/row-value";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { useLabDate, useLabNumber } from "@/components/labs/use-lab-format";
import type { LabResultListResponse } from "@/components/labs/types";
import { useVaccinations } from "@/components/vaccinations/use-vaccinations";
import { useAuth } from "@/hooks/use-auth";
import { useCalendarDate } from "@/hooks/use-calendar-date";
import { ApiError, apiGet, apiPost } from "@/lib/api/api-fetch";
import { cvxForSlug } from "@/lib/health-cards/cvx";
import { healthCardQrSegments } from "@/lib/health-cards/qr";
import { useTranslations } from "@/lib/i18n/context";
import { LabReadingValue } from "@/components/labs/lab-reading-value";
import { PAGES } from "@/lib/links/pages";
import { queryKeys } from "@/lib/query-keys";
import { HEALTH_CARD_MAX_ITEMS } from "@/lib/health-cards/limits";

/**
 * The SMART Health Card page (#1437): pick lab results and vaccinations,
 * create the card, scan its QR code with the iPhone camera or save it as a
 * `.smart-health-card` file.
 *
 * Built on the emergency card's link card (`emergency-card-page.tsx`): one
 * card, the choices as count rows that open a tick list in a sheet
 * (`card-field-rows.tsx`), the action in the card's foot, the QR code drawn
 * on the device from the one copy the server returned. Nothing is stored, so
 * the code exists only until the page is left.
 */

const DOCS_HREF = "https://docs.healthlog.dev/guides/apple-health-card/";
// Rows edge to edge, a line between them; the card's own border is the first
// line, since the page title already names the card (no card header).
const ROW = "border-t first:border-t-0 md:[&>div]:px-6";

interface Status {
  issuer: string | null;
  refusal: "not_configured" | "not_https" | null;
}

interface Issued {
  jws: string;
  qr: string[];
  issuer: string;
}

interface Pick {
  id: string;
  title: string;
  meta: string;
  /** A lab result's value and unit, on the right of its row. */
  value?: React.ReactNode;
}

/** Save the card as the specification's file: `{"verifiableCredential": [jws]}`. */
function saveCard(jws: string, filename: string): void {
  const blob = new Blob([JSON.stringify({ verifiableCredential: [jws] })], {
    type: "application/smart-health-card",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function HealthCardPage({ from }: { from: "labs" | "vaccinations" }) {
  const { t } = useTranslations();
  const { user } = useAuth();
  const status = useQuery({
    queryKey: queryKeys.healthCardStatus(),
    queryFn: () => apiGet<Status>("/api/health-cards"),
  });

  const backLink =
    from === "labs"
      ? { href: PAGES.labs, label: t("labs.title") }
      : { href: PAGES.vaccinations, label: t("vaccinations.title") };

  return (
    <div className="space-y-6">
      <PageHeader title={t("healthCard.title")} backLink={backLink} />
      {status.isError ? (
        <QueryErrorCard
          error={status.error}
          title={t("healthCard.error")}
          onRetry={() => void status.refetch()}
        />
      ) : !status.data ? (
        <div className="flex h-24 items-center justify-center">
          <Loader2 className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none" />
        </div>
      ) : status.data.issuer === null ? (
        <EmptyState
          icon={<QrCode className="size-6" />}
          title={t("healthCard.unavailable")}
        />
      ) : (
        // The emergency card's grid: a card takes half the width at lg.
        <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
          <CardCard
            labsOn={user?.modules?.labs !== false}
            vaccinationsOn={user?.modules?.vaccinations !== false}
          />
        </div>
      )}
      <PageFoot
        links={[
          {
            href: DOCS_HREF,
            label: t("healthCard.docsLink"),
            slot: "health-card-docs-link",
          },
        ]}
      />
    </div>
  );
}

/** In place of a list that could not be read; the other one stays usable. */
function FailedList({
  slot,
  query,
}: {
  slot: "vaccinations" | "labs";
  query: { error: unknown; refetch: () => unknown };
}) {
  return (
    <li className="px-4 py-3 md:px-6">
      <QueryErrorRow
        inset
        slot={`health-card-${slot}-error`}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    </li>
  );
}

function CardCard({
  labsOn,
  vaccinationsOn,
}: {
  labsOn: boolean;
  vaccinationsOn: boolean;
}) {
  const { t } = useTranslations();
  const calendarDate = useCalendarDate();
  const labDate = useLabDate();
  const labNumber = useLabNumber();

  const doses = useVaccinations(null, vaccinationsOn);
  const labs = useQuery({
    queryKey: queryKeys.labResultsForHealthCard(),
    queryFn: () =>
      apiGet<LabResultListResponse>("/api/labs?limit=500&sortDir=desc"),
    enabled: labsOn,
  });

  const dosePicks: Pick[] = [];
  // A card names a vaccine by its CVX code alone; one without is on no card.
  const uncoded = new Set<string>();
  for (const v of vaccinationsOn ? (doses.data?.vaccinations ?? []) : []) {
    const title = v.catalogEntry
      ? t(`vaccinations.catalog.${v.catalogEntry.slug}`)
      : (v.customVaccine?.name ?? v.vaccineName ?? "");
    if (cvxForSlug(v.catalogEntry?.slug)) {
      dosePicks.push({ id: v.id, title, meta: calendarDate(v.occurredAt) });
    } else uncoded.add(title);
  }
  const labPicks: Pick[] = labsOn
    ? (labs.data?.results ?? []).map((r) => ({
        id: r.id,
        title: r.analyte,
        meta: labDate(r.takenAt),
        value: <LabReadingValue reading={r} formatNumber={labNumber} t={t} />,
      }))
    : [];

  const [doseIds, setDoseIds] = useState<Set<string>>(() => new Set());
  const [labIds, setLabIds] = useState<Set<string>>(() => new Set());
  const [issued, setIssued] = useState<{
    card: Issued;
    images: string[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const total = doseIds.size + labIds.size;

  const issue = useMutation({
    mutationKey: queryKeys.healthCardStatus(),
    mutationFn: () =>
      apiPost<Issued>("/api/health-cards", {
        vaccinationIds: [...doseIds],
        labResultIds: [...labIds],
      }),
  });

  async function create() {
    setError(null);
    try {
      const card = await issue.mutateAsync();
      const { default: QRCode } = await import("qrcode");
      const images = await Promise.all(
        card.qr.map((qr) =>
          QRCode.toDataURL(healthCardQrSegments(qr), {
            errorCorrectionLevel: "L",
            margin: 2,
            width: 512,
          }),
        ),
      );
      setIssued({ card, images });
    } catch (err) {
      const code =
        err instanceof ApiError
          ? (err.meta?.errorCode as string | undefined)
          : undefined;
      setError(
        code === "health-card.name-missing"
          ? t("healthCard.nameMissing")
          : t("healthCard.error"),
      );
    }
  }

  const loading =
    (vaccinationsOn && doses.isLoading) || (labsOn && labs.isLoading);

  return (
    // Without a card header the rows start at the card's top edge, as they
    // start under a header elsewhere; the QR code keeps the card's padding.
    <Card
      data-slot="health-card-card"
      className={issued || loading ? undefined : "pt-0 md:pt-0"}
    >
      <CardContent className="space-y-4">
        {/* Always there: a region that arrives with its text is not read. */}
        <p role="status" className="sr-only" data-slot="health-card-status">
          {issued ? t("healthCard.qrAlt") : ""}
        </p>
        {loading ? (
          <div className="flex h-16 items-center justify-center">
            <Loader2 className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none" />
          </div>
        ) : issued ? (
          <>
            <div
              className="flex flex-wrap justify-center gap-4"
              data-slot="health-card-qr"
            >
              {issued.images.map((src) => (
                // eslint-disable-next-line @next/next/no-img-element -- a data URL drawn on the device
                <img
                  key={src}
                  src={src}
                  alt={t("healthCard.qrAlt")}
                  className="size-64 rounded-lg bg-white p-2"
                />
              ))}
            </div>
            <SettingsCardActions>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setIssued(null)}
              >
                {t("healthCard.again")}
              </Button>
              <Button
                size="sm"
                data-slot="health-card-download"
                onClick={() =>
                  saveCard(issued.card.jws, "healthlog.smart-health-card")
                }
              >
                {t("healthCard.download")}
              </Button>
            </SettingsCardActions>
          </>
        ) : (
          <>
            <ul
              className="-mx-4 border-b md:-mx-6"
              data-slot="health-card-rows"
            >
              {dosePicks.length > 0 ? (
                <PickRow
                  slot="vaccinations"
                  label={t("vaccinations.title")}
                  picks={dosePicks}
                  selected={doseIds}
                  onChange={setDoseIds}
                  full={total >= HEALTH_CARD_MAX_ITEMS}
                />
              ) : vaccinationsOn && doses.isError ? (
                <FailedList slot="vaccinations" query={doses} />
              ) : null}
              {labPicks.length > 0 ? (
                <PickRow
                  slot="labs"
                  label={t("labs.title")}
                  picks={labPicks}
                  selected={labIds}
                  onChange={setLabIds}
                  full={total >= HEALTH_CARD_MAX_ITEMS}
                />
              ) : labsOn && labs.isError ? (
                <FailedList slot="labs" query={labs} />
              ) : null}
            </ul>
            {uncoded.size > 0 ? (
              <p className="text-sm" data-slot="health-card-uncoded">
                {t("healthCard.uncoded", { names: [...uncoded].join(", ") })}
              </p>
            ) : null}
            {error ? (
              <p className="text-destructive text-sm" role="alert">
                {error}
              </p>
            ) : null}
            <SettingsCardActions>
              <Button
                size="sm"
                data-slot="health-card-create"
                disabled={issue.isPending || total === 0}
                onClick={() => void create()}
              >
                {issue.isPending ? (
                  <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                ) : null}
                {t("healthCard.create")}
              </Button>
            </SettingsCardActions>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** One choice of the card: its count, and the tick list in a sheet. */
function PickRow({
  slot,
  label,
  picks,
  selected,
  onChange,
  full,
}: {
  slot: string;
  label: string;
  picks: Pick[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  full: boolean;
}) {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  return (
    <>
      <ListItem
        className={ROW}
        data-slot={`health-card-${slot}-row`}
        onSelect={() => setOpen(true)}
        title={label}
        trailing={
          <RowValue chevron>
            {t("healthCard.selected", {
              selected: selected.size,
              total: picks.length,
            })}
          </RowValue>
        }
      />
      <ResponsiveSheet open={open} onOpenChange={setOpen} title={label}>
        <ListGroup data-slot={`health-card-${slot}-picks`}>
          {picks.map((p) => (
            <ListItem
              key={p.id}
              leading={
                <Checkbox
                  id={`health-card-${p.id}`}
                  checked={selected.has(p.id)}
                  disabled={full && !selected.has(p.id)}
                  onCheckedChange={() => toggle(p.id)}
                />
              }
              title={
                <Label
                  htmlFor={`health-card-${p.id}`}
                  className="block cursor-pointer after:absolute after:inset-0 after:content-['']"
                >
                  {p.title}
                </Label>
              }
              meta={p.meta}
              trailing={p.value ? <RowValue>{p.value}</RowValue> : undefined}
            />
          ))}
        </ListGroup>
      </ResponsiveSheet>
    </>
  );
}
