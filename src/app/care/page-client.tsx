"use client";

import { useCallback, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";

import { useAuth } from "@/hooks/use-auth";
import { useMounted } from "@/hooks/use-mounted";
import { usePullToRefresh } from "@/hooks/use-pull-to-refresh";
import { PullToRefreshIndicator } from "@/components/ui/pull-to-refresh-indicator";
import { PageAuthGate } from "@/components/ui/page-auth-gate";
import { CareCustomizeSheet } from "@/components/care/care-customize-sheet";
import { CarePageHeader } from "@/components/care/care-page-header";
import { PageAddProvider } from "@/components/layout/page-add";
import { PageFoot } from "@/components/layout/page-foot";
import { Skeleton } from "@/components/ui/skeleton";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { VorsorgeSection } from "@/components/measurement-reminders/vorsorge-section";
import type { BodySiteSide } from "@/hooks/use-body-sites";
import {
  CARE_ADD_VIEW,
  careAddKinds,
  type CareAddKind,
} from "@/lib/care/add-kinds";
import { parseCheckupsView } from "@/lib/encounters/visit-links";
import { useTranslations } from "@/lib/i18n/context";
import { invalidateKeys, queryKeys } from "@/lib/query-keys";

// The page opens on the checkups list; the visits, procedure and body-site
// tabs load their code when one of them is first shown rather than with the
// page. Until it arrives the panel holds the rows the view itself shows
// while its data loads, so the panel keeps one height from the tap on.
function TabPlaceholder() {
  return (
    <div className="space-y-2" data-slot="care-tab-loading">
      {Array.from({ length: 3 }, (_, index) => (
        <Skeleton key={index} className="h-20 w-full rounded-xl" />
      ))}
    </div>
  );
}

const VisitsSection = dynamic(
  () =>
    import("@/components/encounters/visits-section").then((mod) => ({
      default: mod.VisitsSection,
    })),
  { ssr: false, loading: TabPlaceholder },
);
const ProceduresSection = dynamic(
  () =>
    import("@/components/encounters/procedures-section").then((mod) => ({
      default: mod.ProceduresSection,
    })),
  { ssr: false, loading: TabPlaceholder },
);
const BodySitesSection = dynamic(
  () =>
    import("@/components/body-sites/body-sites-section").then((mod) => ({
      default: mod.BodySitesSection,
    })),
  { ssr: false, loading: TabPlaceholder },
);

/**
 * v1.17.1 — Care (preventive-care) reminders page. The dedicated
 * feature surface for "wann muss ich was wo machen". Auth-gated; the
 * section component owns the list + create flow.
 *
 * v1.18.1 — pull-to-refresh parity with every peer page (labs, mood,
 * measurements): a pull invalidates the measurement-reminders read so the
 * list + server-computed next-due repaint.
 *
 * The page now holds two things, split by a segmented control rather than by a
 * second nav entry: the preventive-care list, and the visits. They answer the
 * same question from two directions — what do I still have to arrange, and what
 * did I actually attend — and the page's own sentence already covers both. A
 * visit carries no module gate for the same reason this page never had one.
 *
 * v1.39.1 — a third tab, the procedure and surgery history. It is the visits
 * list read one way (the visits of kind PROCEDURE, searchable by body site),
 * so it sits beside the visits rather than behind a nav entry of its own, and
 * its read hangs off the same `["encounters"]` root the pull already evicts.
 *
 * v1.39.2 — a fourth tab, the body-site view: procedures and conditions by
 * where on the body they are, with what is linked to them. It starts from the
 * visits (a procedure is one), so it sits here rather than under the illness
 * journal, and its read hangs off the same `["encounters"]` root.
 *
 * The header belongs to the page, not to the view: one title, the wrench and
 * one "Add" stand above the view switch on every tab, drawn here and never
 * by a tab's own (lazily loaded) code, so a switch moves nothing above the
 * strip. "Add" opens what the tab adds, as a menu where the tab adds two
 * things; the create sheets stay with their views (`page-add.tsx`). The
 * address book is a second destination and stands in the page foot.
 *
 * The pull invalidates both reads. Refreshing one and leaving the other stale
 * is how a page ends up showing a visit that closed a checkup still listed as
 * due.
 */
export default function CarePageClient() {
  const { isAuthenticated, isLoading } = useAuth();
  const mounted = useMounted();
  const queryClient = useQueryClient();
  const { t } = useTranslations();
  // A link to one visit (`?visit=<id>`, from a document's link chip) lands on
  // the visits tab, where the section opens it.
  const searchParams = useSearchParams();
  const linkedVisit = searchParams?.get("visit");
  // A link to one treatment series (`?series=<id>`, from the
  // timeline or the search) lands on the visits tab, where the section
  // opens it.
  const linkedSeries = searchParams?.get("series");
  // A link to one body site (`?site=<text>&side=<LEFT|RIGHT|BOTH>`, from a
  // condition's page) lands on the body-site tab with that site picked.
  const linkedSite = searchParams?.get("site")?.trim() || null;
  const linkedSideParam = searchParams?.get("side");
  const linkedSide: BodySiteSide =
    linkedSideParam === "LEFT" ||
    linkedSideParam === "RIGHT" ||
    linkedSideParam === "BOTH"
      ? linkedSideParam
      : null;
  // A link to one tab (`?view=visits`, from a line naming several
  // appointments). Built by `src/lib/encounters/visit-links.ts`, never by hand.
  const linkedView = parseCheckupsView(searchParams?.get("view"));
  const [view, setView] = useState<string>(
    linkedVisit || linkedSeries
      ? "visits"
      : linkedSite
        ? "body-sites"
        : (linkedView ?? "vorsorge"),
  );
  // A link to a visit can arrive while the page is already open (the search
  // opens one from wherever the person is): it moves to the visits tab then
  // too, rather than only on the first render. A link to a tab does the same.
  const [observedVisit, setObservedVisit] = useState(linkedVisit);
  if (linkedVisit !== observedVisit) {
    setObservedVisit(linkedVisit);
    if (linkedVisit) setView("visits");
  }
  const [observedSeries, setObservedSeries] = useState(linkedSeries);
  if (linkedSeries !== observedSeries) {
    setObservedSeries(linkedSeries);
    if (linkedSeries) setView("visits");
  }
  const [observedView, setObservedView] = useState(linkedView);
  if (linkedView !== observedView) {
    setObservedView(linkedView);
    if (linkedView && !linkedVisit) setView(linkedView);
  }

  const refresh = useCallback(
    () =>
      invalidateKeys(queryClient, [
        queryKeys.measurementReminders(),
        queryKeys.encounters(),
      ]),
    [queryClient],
  );
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const pull = usePullToRefresh({ onRefresh: refresh });
  const { canManageDomain, canWriteDomain } = useRecordCapabilities();
  // The views register what "Add" opens; a kind picked before its view has
  // mounted waits here and runs when the view registers.
  const openers = useRef(new Map<string, () => void>());
  const pendingAdd = useRef<string | null>(null);
  const registerAdd = useCallback((kind: string, open: () => void) => {
    openers.current.set(kind, open);
    if (pendingAdd.current === kind) {
      pendingAdd.current = null;
      open();
    }
    return () => {
      if (openers.current.get(kind) === open) openers.current.delete(kind);
    };
  }, []);
  const add = (kind: CareAddKind) => {
    const open =
      view === CARE_ADD_VIEW[kind] ? openers.current.get(kind) : null;
    if (open) {
      open();
      return;
    }
    pendingAdd.current = kind;
    setView(CARE_ADD_VIEW[kind]);
  };
  const addKinds = careAddKinds(view, {
    manageReminders: canManageDomain("measurements"),
    writeVisits: canWriteDomain("profile"),
  });

  if (!mounted || isLoading) {
    return <PageAuthGate />;
  }

  return (
    <div className="space-y-6">
      <PullToRefreshIndicator {...pull} />
      <CarePageHeader
        addKinds={addKinds}
        onAdd={add}
        onCustomize={() => setCustomizeOpen(true)}
      />
      <CareCustomizeSheet
        open={customizeOpen}
        onOpenChange={setCustomizeOpen}
      />
      <PageAddProvider value={registerAdd}>
        {/* The view switch stands one section gap (`gap-6`, the page's
            `space-y-6`) above every view's content, the distance a peer page
            such as Medications keeps between its header and its content. */}
        <Tabs
          value={view}
          onValueChange={(next) => {
            // A pick that was waiting for another view's code is dropped
            // when the person moves on themselves.
            pendingAdd.current = null;
            setView(next);
          }}
        >
          <TabsList aria-label={t("checkups.viewSwitchLabel")}>
            <TabsTrigger value="vorsorge" data-testid="checkups-tab-vorsorge">
              {t("checkups.tabVorsorge")}
            </TabsTrigger>
            <TabsTrigger value="visits" data-testid="checkups-tab-visits">
              {t("checkups.tabVisits")}
            </TabsTrigger>
            <TabsTrigger
              value="procedures"
              data-testid="checkups-tab-procedures"
            >
              {t("checkups.tabProcedures")}
            </TabsTrigger>
            <TabsTrigger
              value="body-sites"
              data-testid="checkups-tab-body-sites"
            >
              {t("checkups.tabBodySites")}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="vorsorge">
            <VorsorgeSection enabled={isAuthenticated} variant="page" />
          </TabsContent>
          <TabsContent value="visits">
            {/* Mounted only on the active tab, so the visits read does not fire
              for a person who never opens it. */}
            <VisitsSection enabled={isAuthenticated} />
          </TabsContent>
          <TabsContent value="procedures">
            <ProceduresSection enabled={isAuthenticated} />
          </TabsContent>
          <TabsContent value="body-sites">
            <BodySitesSection
              enabled={isAuthenticated}
              initialSite={linkedSite}
              initialSide={linkedSide}
            />
          </TabsContent>
        </Tabs>
      </PageAddProvider>
      <PageFoot
        links={[
          {
            href: "/care/practitioners",
            label: t("practitioners.linkLabel"),
            slot: "care-address-book",
          },
        ]}
      />
    </div>
  );
}
