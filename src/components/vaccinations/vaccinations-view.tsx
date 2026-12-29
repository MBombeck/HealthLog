"use client";

/**
 * v1.38.0 — the immunization log surface.
 *
 * A calm, retrospective transcription of a lifetime Impfpass. The list groups
 * doses by their component antigen and shows where each series stands, with the
 * numbers resolved server-side (`src/lib/vaccinations/series.ts`) so this
 * client never re-derives "N von M". Neutral cards, status through a discreet
 * badge only — no red card. It reproduces the record; it does not adjudicate
 * what is due. The one status shown is the booster the person planned, on the
 * antigen's heading (see `vaccination-list.tsx`).
 */
import dynamic from "next/dynamic";
import { useState } from "react";
import { Plus, Syringe } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useContextLinks } from "@/components/layout/context-links";
import { PageFoot } from "@/components/layout/page-foot";
import { healthCardHref } from "@/lib/links/pages";
import { ListItem } from "@/components/ui/list-row";
import {
  PageCustomizeButton,
  PageCustomizeGroup,
  PageCustomizeSheet,
} from "@/components/ui/page-customize";
import { PageHeader } from "@/components/ui/page-header";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { RowValue } from "@/components/ui/row-value";
import { Skeleton } from "@/components/ui/skeleton";
import { useDeepLinkedRecord } from "@/hooks/use-deep-linked-record";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useTranslations } from "@/lib/i18n/context";

import { VaccinationList } from "./vaccination-list";
import { boosterOfferFor } from "./booster-offer";
import { CustomVaccineList } from "./custom-vaccine-list";
import { VaccinationViewRow } from "./vaccination-view-row";

// The add and edit sheet (form, catalogue picker, document and practitioner
// pickers) is the heaviest part of the page and is needed only on a tap: its
// chunk loads the first time the sheet opens and stays mounted afterwards.
const VaccinationSheet = dynamic(
  () => import("./vaccination-sheet").then((m) => m.VaccinationSheet),
  { ssr: false },
);
import {
  useCustomVaccines,
  useVaccinations,
  type Vaccination,
} from "./use-vaccinations";

// The booster offer appears only after a dose is saved; it loads then.
const BoosterMintPrompt = dynamic(
  () =>
    import("./booster-mint-prompt").then((m) => ({
      default: m.BoosterMintPrompt,
    })),
  { ssr: false },
);

export function VaccinationsView() {
  const { t } = useTranslations();
  const { canWriteDomain, canManageDomain, inSharedRecord } =
    useRecordCapabilities();
  // `POST /api/vaccinations` answers at WRITE; the edit, the delete and the
  // restore behind it are all MANAGE. The page is presentable to every
  // `profile`-scoped grant, so without this a READ delegate was shown add,
  // edit and delete, and every one of them was refused by a server that was
  // right to refuse. Same split, same domain, same shape as the address book
  // next door.
  const canAddDose = canWriteDomain("profile");
  const canManageProfile = canManageDomain("profile");
  // Planning the booster mints a `MeasurementReminder`, which lives in the
  // measurements section rather than this one. A grant that opened only the
  // health background is refused there, so the offer is not made.
  const canPlanBooster = canWriteDomain("measurements");
  const { data, isLoading, isError, error, refetch } = useVaccinations();
  const records = data?.vaccinations ?? [];
  // v1.42 (#1005) — the record's own definitions, listed below the log once
  // there is one. A failed read leaves the section out rather than claiming
  // there are none; the picker reads the same query and says the same.
  const customs = useCustomVaccines();

  // One sheet for create and edit. Bumped `session` remounts it so a second
  // open never shows the first's values.
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Vaccination | null>(null);
  const [session, setSession] = useState(0);
  // The just-created dose whose catalogue entry carries a booster interval;
  // drives the one-time mint offer, cleared on confirm or decline.
  const [boosterFor, setBoosterFor] = useState<Vaccination | null>(null);
  // Boosters coming due also reach the care calendar, a feed: its row sits
  // in the wrench sheet, never as a chip under the header.
  const feedLinks = useContextLinks("/vaccinations");
  const [customizeOpen, setCustomizeOpen] = useState(false);

  const openCreate = () => {
    setEditing(null);
    setSession((n) => n + 1);
    setSheetOpen(true);
  };
  const openEdit = (record: Vaccination) => {
    setEditing(record);
    setSession((n) => n + 1);
    setSheetOpen(true);
  };

  // `?dose=<id>` — a document's link chip names the dose it is filed
  // against. Scroll to it, and open it for someone who may edit it.
  useDeepLinkedRecord({
    param: "dose",
    records: data?.vaccinations,
    anchorAttribute: "data-vaccination-id",
    open: canManageProfile ? openEdit : undefined,
  });

  // Icon-only under `sm`: beside the view switch and the wrench, the label
  // left the title a column narrower than its own word.
  const addButton = canAddDose ? (
    <Button
      className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-0"
      data-slot="vaccination-add"
      aria-label={t("common.add")}
      onClick={openCreate}
    >
      <Plus className="size-4" />
      <span className="hidden sm:inline">{t("common.add")}</span>
    </Button>
  ) : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={
          <span data-tour-id="vaccinations-hero">
            {t("vaccinations.title")}
          </span>
        }
        // The empty state carries the add action while the Impfpass is
        // empty; the header offers it once there is a list to add to.
        actions={
          <>
            {records.length > 0 || feedLinks.length > 0 ? (
              <PageCustomizeButton onClick={() => setCustomizeOpen(true)} />
            ) : null}
            {!isLoading && !isError && records.length === 0 ? null : addButton}
          </>
        }
      />
      <PageCustomizeSheet open={customizeOpen} onOpenChange={setCustomizeOpen}>
        {records.length > 0 ? (
          <PageCustomizeGroup group="display">
            <VaccinationViewRow />
          </PageCustomizeGroup>
        ) : null}
        {feedLinks.length > 0 ? (
          <PageCustomizeGroup group="data">
            {feedLinks.map((link) => (
              <ListItem
                key={link.surface}
                data-slot="vaccinations-customize-link"
                data-surface={link.surface}
                title={t(link.labelKey)}
                href={link.href}
                trailing={<RowValue chevron />}
              />
            ))}
          </PageCustomizeGroup>
        ) : null}
      </PageCustomizeSheet>

      {session > 0 ? (
        <VaccinationSheet
          key={session}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          vaccination={editing}
          onCreated={(created) => {
            // Offer the booster only when the catalogue entry carries an
            // interval and its antigen has none planned yet; a free-text or
            // one-off dose never prompts.
            if (
              canPlanBooster &&
              boosterOfferFor(created, data?.renewals ?? [])
            )
              setBoosterFor(created);
          }}
        />
      ) : null}

      {boosterFor ? (
        <BoosterMintPrompt
          key={boosterFor.id}
          record={boosterFor}
          onClose={() => setBoosterFor(null)}
        />
      ) : null}

      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : isError ? (
        // A read failure is not an empty Impfpass — surface the error + Retry so
        // an outage never reads as "nothing logged yet".
        <QueryErrorCard
          error={error}
          title={t("vaccinations.listLoadError")}
          onRetry={() => void refetch()}
        />
      ) : records.length > 0 ? (
        <VaccinationList
          records={records}
          renewals={data?.renewals}
          onEdit={canManageProfile ? openEdit : undefined}
        />
      ) : (
        <EmptyState
          icon={<Syringe className="size-6" />}
          title={t("vaccinations.empty.title")}
          action={
            canAddDose ? (
              <Button
                className="min-h-11 sm:min-h-9"
                data-slot="vaccination-add-empty"
                onClick={openCreate}
              >
                <Plus className="size-4" />
                {t("common.add")}
              </Button>
            ) : undefined
          }
        />
      )}

      <CustomVaccineList
        customs={customs.data ?? []}
        canAdd={canAddDose}
        canManage={canManageProfile}
      />

      {/* #1437: a card for Apple Health, issued by the owner only. */}
      {!inSharedRecord && records.length > 0 ? (
        <PageFoot
          links={[
            {
              href: healthCardHref("vaccinations"),
              label: t("healthCard.footLink"),
              slot: "vaccinations-health-card-link",
            },
          ]}
        />
      ) : null}
    </div>
  );
}
