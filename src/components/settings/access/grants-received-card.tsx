"use client";

import { FolderOpen, Loader2 } from "lucide-react";

import {
  GrantActionAlert,
  grantActionErrorKey,
  type GrantAction,
} from "@/components/settings/access/grant-action-error";
import {
  GRANT_CARD_BODY,
  GrantRowItem,
  isOpenGrant,
} from "@/components/settings/access/grant-row";
import { OpenRecordButton } from "@/components/settings/access/open-record-button";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { ListCapNotice } from "@/components/ui/list-cap-notice";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useTranslations } from "@/lib/i18n/context";
import { accountLabel } from "@/lib/sharing/account-access-view";
import {
  useAcceptGrant,
  useAccountGrants,
  useRenounceGrant,
  type GrantRow,
} from "@/lib/queries/use-account-grants";

/**
 * The records this account has been offered, and the ones it holds.
 *
 *   * **Accept.** An invitation confers nothing until this button is pressed.
 *     That is the consent handshake, so what it asks for stands above it.
 *   * **Open.** The row's one button once the grant is active.
 *   * **Hand back.** The delegate's own way out, in the row's menu, attributed
 *     as theirs so the owner's record can tell "I withdrew it" from "they gave
 *     it back".
 *
 * Both acts can be refused in ways the person can do something about: an
 * invitation that lapsed before it was opened, and the last Guardian who may
 * not hand back a profile that would then have nobody looking after it. The
 * refusal renders on its own row, read off the mutation (`variables` says
 * which row failed), with the row's control still there.
 */
export function GrantsReceivedCard({
  managedIds = [],
}: {
  /**
   * The profiles listed under "Records you look after". They are opened and
   * handed back there, so an active grant on one is not a second row here.
   */
  managedIds?: readonly string[];
}) {
  const { t } = useTranslations();
  const { data, isLoading, isError, error, refetch } = useAccountGrants();
  const accept = useAcceptGrant();
  const renounce = useRenounceGrant();

  const received = (data?.received ?? []).filter(
    (grant) =>
      isOpenGrant(grant) &&
      !(grant.state === "ACTIVE" && managedIds.includes(grant.account.id)),
  );
  // Nothing shared: no card (`src/lib/data/shown.ts`).
  if (!isLoading && !isError && received.length === 0) return null;

  return (
    <SettingsCard flush data-slot="grants-received-card">
      <SettingsCardHeader
        rows
        anchor="shared-with-you"
        icon={FolderOpen}
        title={t("recordSharing.received.title")}
      />
      <div className={GRANT_CARD_BODY}>
        {isLoading && (
          <div className="flex min-h-14 items-center px-4 py-2 md:px-6">
            <Loader2
              className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none"
              aria-label={t("common.loading")}
            />
          </div>
        )}
        {isError && (
          <div className="p-4 md:px-6">
            <QueryErrorRow inset error={error} onRetry={() => void refetch()} />
          </div>
        )}
        {received.length > 0 && (
          <ul
            data-slot="grants-received-list"
            className="divide-border/70 divide-y"
          >
            {received.map((grant) =>
              grant.state === "PENDING" ? (
                <GrantRowItem
                  key={grant.id}
                  grant={grant}
                  side="received"
                  decision={renderDecision(grant)}
                  failure={renderFailure(grant)}
                />
              ) : (
                <GrantRowItem
                  key={grant.id}
                  grant={grant}
                  side="received"
                  failure={renderFailure(grant)}
                  actions={<OpenRecordButton accountId={grant.account.id} />}
                  menu="grant"
                  remove={renounceCopy(
                    t,
                    accountLabel(grant.account),
                    renounce.isPending,
                    () => renounce.mutate(grant.id),
                  )}
                />
              ),
            )}
          </ul>
        )}
        <ListCapNotice cap={data?.cap} />
      </div>
    </SettingsCard>
  );

  /**
   * The refusal this row is carrying, if it is the row that was refused.
   *
   * Guarded on `variables` rather than rendered under the list, because a
   * panel with two pending invitations would otherwise show one row's failure
   * with no way to tell which act it belonged to.
   */
  function renderFailure(grant: GrantRow) {
    const failure = failedAction(grant.id);
    if (!failure) return null;
    return (
      <GrantActionAlert
        grantId={grant.id}
        message={t(grantActionErrorKey(failure.error, failure.action))}
        retrying={failure.pending}
        onRetry={failure.retry}
      />
    );
  }

  /** Which of the two acts failed on this row, and how to run it again. */
  function failedAction(grantId: string): {
    action: GrantAction;
    error: unknown;
    pending: boolean;
    retry: () => void;
  } | null {
    if (accept.isError && accept.variables === grantId) {
      return {
        action: "accept",
        error: accept.error,
        pending: accept.isPending,
        retry: () => accept.mutate(grantId),
      };
    }
    if (renounce.isError && renounce.variables === grantId) {
      return {
        action: "renounce",
        error: renounce.error,
        pending: renounce.isPending,
        retry: () => renounce.mutate(grantId),
      };
    }
    return null;
  }

  /**
   * The two answers to an invitation, under what accepting it means. Declining
   * is the same act as handing an access back, before it was ever used.
   */
  function renderDecision(grant: GrantRow) {
    return (
      <div className="space-y-2">
        {renderConsent(grant)}
        <ActionPair>
          <ConfirmButton
            label={t("recordSharing.received.decline")}
            title={t("recordSharing.received.declineTitle", {
              name: accountLabel(grant.account),
            })}
            body={t("recordSharing.received.declineBody")}
            confirmLabel={t("recordSharing.received.decline")}
            slot="grant-decline"
            size="sm"
            destructive
            pending={renounce.isPending}
            onConfirm={() => renounce.mutate(grant.id)}
          />
          <Button
            size="sm"
            data-slot="grant-accept"
            disabled={accept.isPending}
            onClick={() => accept.mutate(grant.id)}
          >
            {accept.isPending
              ? t("recordSharing.received.accepting")
              : t("recordSharing.received.accept")}
          </Button>
        </ActionPair>
      </div>
    );
  }

  /**
   * The delegate's half of the consent, on the screen where they give it.
   *
   * A write invitation asks for something a read invitation does not: that the
   * person put entries into somebody else's health record under their own
   * name, permanently, with no way to take one back. A manage invitation asks
   * for more again — that they change and remove what the owner wrote — and it
   * gets its own sentence rather than a stronger adjective on the write one,
   * because the two are different responsibilities and the difference is the
   * whole reason the third level exists. Both are worth one sentence before
   * the button rather than a sentence after the first entry.
   *
   * Shown only while the invitation is unanswered — once accepted, the level
   * and the sections are the row's own lines and this would be nagging.
   */
  function renderConsent(grant: GrantRow) {
    if (grant.state !== "PENDING") return null;
    if (grant.access === "MANAGE") {
      return (
        <p data-slot="grant-manage-consent" className="text-foreground text-sm">
          {t("recordSharing.received.manageConsent", {
            name: accountLabel(grant.account),
          })}
        </p>
      );
    }
    if (grant.access !== "WRITE") return null;
    return (
      <p data-slot="grant-write-consent" className="text-foreground text-sm">
        {t("recordSharing.received.writeConsent", {
          name: accountLabel(grant.account),
        })}
      </p>
    );
  }
}

/** The question before a grant is handed back, for `RowMenu`'s last entry. */
export function renounceCopy(
  t: (key: string, params?: Record<string, string | number>) => string,
  name: string,
  pending: boolean,
  onConfirm: () => void,
) {
  return {
    label: t("recordSharing.received.renounce"),
    title: t("recordSharing.received.renounceTitle", { name }),
    body: t("recordSharing.received.renounceBody", { name }),
    pending,
    onConfirm,
  };
}
