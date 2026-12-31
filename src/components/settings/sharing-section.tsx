"use client";

/**
 * v1.11.0 — Settings → Sharing (Epic C, C7).
 *
 * The OWNER surface for clinician share links. A share link is a time-boxed,
 * scope-frozen, read-only view of the owner's own health record at
 * `/c/<token>`, optionally exposing a scoped read-only FHIR face. The raw
 * `hls_` token is shown EXACTLY ONCE on create — the list never carries it
 * (the server only stores its hash).
 *
 * The create form + one-time reveal live in the shared `ShareLinkCreateForm`
 * (mounted here and from the document detail sheet's Share action); this
 * section owns the create card chrome plus the active/revoked lists and the
 * revoke action. Reads unwrap `(await res.json()).data`; the query key comes
 * from the centralised factory. No markdown anywhere — every value renders as
 * escaped React text.
 *
 * v1.18.7 — restored as a first-class Settings section. The visible heading +
 * subtitle now come from the shared shell chrome in the route; this body is
 * the share-links card. Cards paint through `<SettingsCard>` so the surface
 * matches every sibling section 1:1.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { FileText, KeyRound, Link2, List } from "lucide-react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Skeleton } from "@/components/ui/skeleton";
import { TagChip } from "@/components/ui/tag-chip";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { RowMenu } from "@/components/ui/row-menu";
import {
  AccessTable,
  accessMeta,
  type AccessRow,
} from "@/components/settings/access-table";
import type { TokenState } from "@/lib/auth/token-state";
import {
  MAX_DAYS,
  ShareLinkCreateForm,
  type ShareLinkSummary,
} from "@/components/settings/share-link-create-form";
import { useAuth } from "@/hooks/use-auth";
import { useModuleEnabled } from "@/hooks/use-module-enabled";
import { useMounted } from "@/hooks/use-mounted";
import { useInstant } from "@/hooks/use-instant";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiDelete, apiGet } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";

export function SharingSection() {
  // v1.18.7 — the visible heading + subtitle come from the shared settings
  // shell chrome in the route; this body is the share-links card only.
  return (
    <div className="space-y-4">
      <ShareLinksCard />
    </div>
  );
}

/**
 * Carry a closed link's window and lifetime into a new create form.
 *
 * The window is measured from the frozen `rangeStart` to now (a rolling link
 * has no end), the lifetime from when it was created to when it would have
 * expired. Both are clamped into the form's own bounds so a very old link
 * cannot seed an out-of-range value.
 */
function prefillFrom(link: ShareLinkSummary) {
  const day = 86_400_000;
  const rangeDays = Math.max(
    1,
    Math.round((Date.now() - new Date(link.rangeStart).getTime()) / day),
  );
  const expiryDays = Math.min(
    MAX_DAYS,
    Math.max(
      1,
      Math.round(
        (new Date(link.expiresAt).getTime() -
          new Date(link.createdAt).getTime()) /
          day,
      ),
    ),
  );
  return { key: Date.now(), label: link.label, rangeDays, expiryDays };
}

/** A share link read as a token: open, revoked by its owner, or run out. */
function shareLinkState(link: ShareLinkSummary): TokenState {
  if (link.active) return "active";
  return link.revokedAt ? "revoked" : "expired";
}

function ShareLinksCard() {
  const [{ t }, fmt] = [useTranslations(), useFormatters()];
  const instant = useInstant();
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  // With the doctor report off a link serves its documents only, so there is
  // no scope to choose. Read after hydration, like every module gate.
  const mounted = useMounted();
  const reportEnabled = useModuleEnabled("doctorReport");
  const documentOnly = mounted && !reportEnabled;

  // A re-mint carries the closed link's label, window and lifetime across, so
  // the only thing left to decide is the scope it never had. Keyed so the form
  // remounts and picks the values up as its initial state.
  const [prefill, setPrefill] = useState<{
    key: number;
    label: string;
    rangeDays: number;
    expiryDays: number;
  } | null>(null);

  const {
    data: links,
    isError,
    error,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: queryKeys.shareLinks(),
    queryFn: () =>
      apiGet<{ shareLinks: ShareLinkSummary[] }>("/api/share-links").then(
        (data) => data.shareLinks,
      ),
    enabled: isAuthenticated,
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/share-links/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.shareLinks() });
      toastWrittenOutcome("success", t("settings.sharing.revokedToast"));
    },
    // A refused revoke leaves the link working; that has to be said, since
    // the dialog that asked has already closed.
    onError: (failure) =>
      showErrorToast(t("settings.sharing.revokeFailed"), { cause: failure }),
  });

  const rows: AccessRow[] = (links ?? []).map((link) => ({
    id: link.id,
    name: link.label,
    access: <ShareLinkChips link={link} />,
    date: fmt.dateTime(link.expiresAt),
    meta: link.needsReselection
      ? t("settings.sharing.statusNeedsReselect")
      : accessMeta(shareLinkState(link), link.lastAccessAt, t, instant),
    // How often it was opened: the one sign that a link was passed on.
    metaDetail:
      link.accessCount > 0
        ? `${t("settings.sharing.accessCount")}: ${link.accessCount}`
        : undefined,
    // On a phone an open link shows the day it ends, the one date that
    // matters and the one that fits beside the chip.
    phoneMeta: link.active
      ? [`${t("settings.sharing.expires")}: ${fmt.date(link.expiresAt)}`]
      : undefined,
    // A link waiting for its contents to be picked again stays in view: its
    // replacement is the one thing left to do.
    closed: !link.active && !link.needsReselection,
    menu: link.active ? (
      <RowMenu
        label={t("settings.tokenList.menuLabel", { name: link.label })}
        remove={{
          label: t("settings.sharing.revoke"),
          title: t("settings.sharing.revoke"),
          body: t("settings.sharing.revokeDescription"),
          onConfirm: () => revokeMutation.mutate(link.id),
          pending: revokeMutation.isPending,
        }}
        slot={`share-link-${link.id}`}
      />
    ) : link.needsReselection && !documentOnly ? (
      // A link whose frozen scope predates the selection model served a
      // scope nobody chose, so it was closed; its replacement starts here.
      <RowMenu
        label={t("settings.tokenList.menuLabel", { name: link.label })}
        slot={`share-link-${link.id}`}
      >
        <DropdownMenuItem
          data-testid={`share-reselect-${link.id}`}
          onSelect={() => {
            setPrefill(prefillFrom(link));
            // The form it fills sits in the card above.
            document
              .getElementById("share-link-create")
              ?.scrollIntoView({ block: "start" });
          }}
        >
          {t("settings.sharing.reselectAction")}
        </DropdownMenuItem>
      </RowMenu>
    ) : undefined,
  }));

  // Two cards: making a link and the links already out are separate jobs, and
  // a growing list under the form pushed the create action out of reach.
  return (
    <>
      <SettingsCard id="share-link-create" className="scroll-mt-28">
        <SettingsCardHeader
          icon={Link2}
          title={t("settings.sharing.createTitle")}
        />

        <ShareLinkCreateForm
          key={prefill?.key ?? "new"}
          documentOnly={documentOnly}
          initialLabel={prefill?.label}
          initialRangeDays={prefill?.rangeDays}
          initialExpiryDays={prefill?.expiryDays}
        />
      </SettingsCard>

      <SettingsCard flush data-testid="share-links-card">
        <SettingsCardHeader
          rows
          anchor="share-links-active"
          icon={List}
          title={t("settings.sharing.activeTitle")}
        />
        {isError ? (
          // A read failure must not read as "no active links" on a clinical
          // sharing surface — that is the §6 fall-through this card must avoid.
          <div className="border-t px-4 py-4 md:px-6">
            <QueryErrorRow inset error={error} onRetry={() => refetch()} />
          </div>
        ) : isLoading ? (
          <div
            className="space-y-2 border-t px-4 py-4 md:px-6"
            data-testid="share-links-loading"
          >
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
          </div>
        ) : (
          <>
            {rows.some((row) => !row.closed) ? null : (
              <EmptyState
                variant="plain"
                className="border-t px-4 md:px-6"
                data-testid="share-active-empty"
                title={t("settings.sharing.noActive")}
              />
            )}
            {rows.length > 0 ? (
              <AccessTable
                rows={rows}
                caption={t("settings.sharing.activeTitle")}
                columns={{
                  name: t("settings.sharing.label"),
                  access: t("settings.tokenList.scopeColumn"),
                  date: t("settings.sharing.expires"),
                  meta: t("settings.tokenTableLastUsed"),
                  actions: t("settings.tokenTableActions"),
                }}
                showClosedLabel={(count) =>
                  t("settings.sharing.inactiveTitle", { count })
                }
                hideClosedLabel={t("settings.sharing.hideInactive")}
                testId="share-links-table"
                rowTestId="share-link-row"
                toggleTestId="share-links-show-closed"
              />
            ) : null}
          </>
        )}
      </SettingsCard>
    </>
  );
}

/** What a share link carries beyond the record: a passphrase, documents. */
function ShareLinkChips({ link }: { link: ShareLinkSummary }) {
  const { t } = useTranslations();
  if (!link.protected && link.documentCount === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {link.protected ? (
        <TagChip
          className="inline-flex items-center gap-1"
          data-testid="share-protected-badge"
        >
          <KeyRound className="size-2.5" aria-hidden="true" />
          {t("settings.sharing.protected")}
        </TagChip>
      ) : null}
      {link.documentCount > 0 ? (
        <TagChip
          className="inline-flex items-center gap-1"
          data-testid="share-doc-count-badge"
          aria-label={t("settings.sharing.documentCount", {
            count: link.documentCount,
          })}
        >
          <FileText className="size-2.5" aria-hidden="true" />
          {link.documentCount}
        </TagChip>
      ) : null}
    </span>
  );
}
