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
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { FileText, KeyRound, Link2, List, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { EmptyState } from "@/components/ui/empty-state";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Skeleton } from "@/components/ui/skeleton";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import {
  MAX_DAYS,
  ShareLinkCreateForm,
  type ShareLinkSummary,
} from "@/components/settings/share-link-create-form";
import { useAuth } from "@/hooks/use-auth";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiDelete, apiGet } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";

export function SharingSection() {
  // v1.18.7 — the visible heading + subtitle come from the shared settings
  // shell chrome in the route; this body is the share-links card only.
  return (
    <div className="space-y-6">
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

/** One share link as a row of the card: at least 56 px, on the card's inset. */
const ROW =
  "flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 md:px-6";

function ShareLinksCard() {
  const [{ t }, fmt] = [useTranslations(), useFormatters()];
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();

  const [showRevoked, setShowRevoked] = useState(false);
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

  const activeLinks = useMemo(
    () => (links ?? []).filter((l) => l.active),
    [links],
  );
  const inactiveLinks = useMemo(
    () => (links ?? []).filter((l) => !l.active),
    [links],
  );

  // Two cards: making a link and the links already out are separate jobs, and
  // a growing list under the form pushed the create action out of reach.
  return (
    <>
      <SettingsCard id="share-link-create" className="scroll-mt-28">
        <SettingsCardHeader
          icon={Link2}
          title={t("settings.sharing.createTitle")}
        />
        <p className="text-sm">{t("settings.sharing.createDetail")}</p>

        <ShareLinkCreateForm
          key={prefill?.key ?? "new"}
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
        <div className="border-border/70 divide-border/70 divide-y border-t">
          {isError ? (
            // A read failure must not read as "no active links" on a clinical
            // sharing surface — that is the §6 fall-through this card must avoid.
            <div className="p-4 md:px-6">
              <QueryErrorCard error={error} onRetry={() => refetch()} />
            </div>
          ) : isLoading ? (
            <div
              className="space-y-2 p-4 md:px-6"
              data-testid="share-links-loading"
            >
              <Skeleton className="h-10 w-full rounded-lg" />
              <Skeleton className="h-10 w-full rounded-lg" />
            </div>
          ) : (
            <>
              {activeLinks.length === 0 ? (
                <EmptyState
                  variant="plain"
                  className="px-4 md:px-6"
                  data-testid="share-active-empty"
                  title={t("settings.sharing.noActive")}
                />
              ) : (
                <ul
                  className="divide-border/70 divide-y"
                  data-testid="share-active-list"
                >
                  {activeLinks.map((link) => (
                    <li key={link.id} className={ROW}>
                      <div className="min-w-0 flex-1 basis-56">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="min-w-0 text-sm font-medium break-words">
                            {link.label}
                          </p>
                          <Badge className="bg-success/15 text-success text-xs">
                            {t("settings.sharing.statusActive")}
                          </Badge>
                          {link.protected && (
                            <Badge
                              variant="outline"
                              className="gap-1 text-xs"
                              data-testid="share-protected-badge"
                            >
                              <KeyRound className="h-2.5 w-2.5" />
                              {t("settings.sharing.protected")}
                            </Badge>
                          )}
                          {link.documentCount > 0 && (
                            <Badge
                              variant="outline"
                              className="gap-1 text-xs"
                              data-testid="share-doc-count-badge"
                              aria-label={t("settings.sharing.documentCount", {
                                count: link.documentCount,
                              })}
                            >
                              <FileText className="h-2.5 w-2.5" />
                              {link.documentCount}
                            </Badge>
                          )}
                        </div>
                        {/* One meta line: when it ends, how often it was
                            opened and when last. When it was made is the
                            line's tooltip. */}
                        <p
                          className="text-muted-foreground flex flex-wrap gap-x-3 text-xs"
                          title={`${t("settings.sharing.created")}: ${fmt.date(link.createdAt)}`}
                        >
                          <span>
                            {t("settings.sharing.expires")}:{" "}
                            {fmt.dateTime(link.expiresAt)}
                          </span>
                          <span>
                            {t("settings.sharing.accessCount")}:{" "}
                            {link.accessCount}
                            {link.lastAccessAt
                              ? `, ${fmt.dateTime(link.lastAccessAt)}`
                              : ""}
                          </span>
                        </p>
                      </div>
                      <ConfirmButton
                        label={t("settings.sharing.revoke")}
                        title={t("settings.sharing.revoke")}
                        body={t("settings.sharing.revokeDescription")}
                        confirmLabel={t("settings.sharing.revoke")}
                        onConfirm={() => revokeMutation.mutate(link.id)}
                        pending={
                          revokeMutation.isPending &&
                          revokeMutation.variables === link.id
                        }
                        size="sm"
                        className="shrink-0"
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        destructive
                      />
                    </li>
                  ))}
                </ul>
              )}

              {inactiveLinks.length > 0 && (
                <>
                  <button
                    type="button"
                    aria-expanded={showRevoked}
                    onClick={() => setShowRevoked((prev) => !prev)}
                    className="hover:bg-muted/40 focus-visible:ring-ring/50 flex min-h-14 w-full items-center px-4 py-2 text-left text-sm font-medium transition-colors focus-visible:ring-[3px] focus-visible:outline-none focus-visible:ring-inset md:px-6"
                  >
                    {t("settings.sharing.inactiveTitle", {
                      count: inactiveLinks.length,
                    })}
                  </button>
                  {showRevoked && (
                    <ul
                      className="divide-border/70 divide-y"
                      data-testid="share-inactive-list"
                    >
                      {inactiveLinks.map((link) => (
                        <li key={link.id} className={ROW}>
                          <div className="min-w-0 flex-1 basis-56">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="min-w-0 text-sm font-medium break-words">
                                {link.label}
                              </p>
                              <Badge variant="secondary" className="text-xs">
                                {link.needsReselection
                                  ? t("settings.sharing.statusNeedsReselect")
                                  : link.revokedAt
                                    ? t("settings.sharing.statusRevoked")
                                    : t("settings.sharing.statusExpired")}
                              </Badge>
                            </div>
                            {/* A link whose frozen scope predates the
                                selection model. It served a scope nobody
                                chose, so it was closed; the owner re-mints
                                above with the label, window and expiry still
                                in front of them. */}
                            <p className="text-muted-foreground text-xs">
                              {link.needsReselection
                                ? t("settings.sharing.reselectReason")
                                : `${t("settings.sharing.accessCount")}: ${link.accessCount}`}
                            </p>
                          </div>
                          {link.needsReselection ? (
                            <div
                              className="shrink-0"
                              data-testid={`share-needs-reselect-${link.id}`}
                            >
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-testid={`share-reselect-${link.id}`}
                                onClick={() => {
                                  setPrefill(prefillFrom(link));
                                  // The form it fills sits in the card above.
                                  document
                                    .getElementById("share-link-create")
                                    ?.scrollIntoView({ block: "start" });
                                }}
                              >
                                {t("settings.sharing.reselectAction")}
                              </Button>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </SettingsCard>
    </>
  );
}
