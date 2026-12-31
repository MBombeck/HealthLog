"use client";

import { useState } from "react";
import { Loader2, Users } from "lucide-react";

import {
  GrantActionAlert,
  grantActionErrorKey,
} from "@/components/settings/access/grant-action-error";
import { GrantInviteSheet } from "@/components/settings/access/grant-invite-form";
import {
  GRANT_CARD_BODY,
  GrantRowItem,
  isOpenGrant,
} from "@/components/settings/access/grant-row";
import { revokeBody } from "@/components/settings/access/revoke-body";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCardRowsFoot } from "@/components/settings/_card-rows-foot";
import { useOpenOnAnchor } from "@/components/settings/use-open-on-anchor";
import { Button } from "@/components/ui/button";
import { ListCapNotice } from "@/components/ui/list-cap-notice";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useTranslations } from "@/lib/i18n/context";
import { accountLabel } from "@/lib/sharing/account-access-view";
import {
  useAccountGrants,
  useRevokeGrant,
  type GrantRow,
} from "@/lib/queries/use-account-grants";

/**
 * Who can open this record: everybody who has access now or has been invited,
 * one row each, and the way to invite somebody. Ended access is history
 * (`access-history.tsx`). With nobody yet, the card still offers the
 * invitation.
 *
 * Revoking asks once and then does it. No step-up, no typed confirmation:
 * reducing access must never be harder than granting it was. What the dialog
 * says depends on what the grant could do, see {@link revokeBody}.
 */
export function GrantsGivenCard() {
  const { t } = useTranslations();
  const { data, isLoading, isError, error, refetch } = useAccountGrants();
  const revoke = useRevokeGrant();
  const [inviting, setInviting] = useState(false);
  useOpenOnAnchor("share-invite", () => setInviting(true));

  const given = (data?.given ?? []).filter(isOpenGrant);

  return (
    <SettingsCard flush data-slot="grants-given-card">
      <SettingsCardHeader
        rows
        anchor="shared-by-you"
        icon={Users}
        title={t("recordSharing.given.title")}
      />
      {isLoading && (
        <div className="flex min-h-14 items-center border-t px-4 py-2 md:px-6">
          <Loader2
            className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none"
            aria-label={t("common.loading")}
          />
        </div>
      )}
      {isError && (
        <div className="border-t px-4 py-4 md:px-6">
          <QueryErrorRow inset error={error} onRetry={() => void refetch()} />
        </div>
      )}
      {data && given.length > 0 && (
        <div className={GRANT_CARD_BODY}>
          <ul
            data-slot="grants-given-list"
            className="divide-border/70 divide-y"
          >
            {given.map((grant) => (
              <GrantRowItem
                key={grant.id}
                grant={grant}
                side="given"
                menu="grant"
                remove={removal(grant, data.retentionDays)}
                failure={renderFailure(grant)}
              />
            ))}
          </ul>
          <ListCapNotice cap={data.cap} />
        </div>
      )}
      <SettingsCardRowsFoot id="share-invite" className="scroll-mt-28">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-slot="grant-invite-open"
          onClick={() => setInviting(true)}
        >
          {t("recordSharing.invite.title")}
        </Button>
      </SettingsCardRowsFoot>
      <GrantInviteSheet open={inviting} onOpenChange={setInviting} />
    </SettingsCard>
  );

  /**
   * A refused revoke, on the row it was refused for: the dialog has closed by
   * the time the server answers, so without this the refusal is silence. Read
   * off the mutation, so `variables` decides which row wears it.
   */
  function renderFailure(grant: GrantRow) {
    if (!revoke.isError || revoke.variables !== grant.id) return null;
    return (
      <GrantActionAlert
        grantId={grant.id}
        message={t(grantActionErrorKey(revoke.error, "revoke"))}
        retrying={revoke.isPending}
        onRetry={() => revoke.mutate(grant.id)}
      />
    );
  }

  function removal(grant: GrantRow, retentionDays: number) {
    const name = accountLabel(grant.account);
    return {
      label:
        grant.state === "PENDING"
          ? t("recordSharing.given.withdrawInvite")
          : t("recordSharing.given.revoke"),
      title: t("recordSharing.given.revokeTitle", { name }),
      body: revokeBody({ t, access: grant.access, name, retentionDays }),
      pending: revoke.isPending,
      onConfirm: () => revoke.mutate(grant.id),
    };
  }
}
