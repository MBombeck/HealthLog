"use client";

import { useState } from "react";

import {
  GrantActionAlert,
  grantActionErrorKey,
  stepUpErrorKey,
} from "@/components/settings/access/grant-action-error";
import { endOfDayIso } from "@/components/settings/access/grant-invite-form";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import {
  ReproofCancelledError,
  useRecentProof,
} from "@/components/settings/security-section/use-recent-proof";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RowMenu } from "@/components/ui/row-menu";
import { useAuth } from "@/hooks/use-auth";
import { ApiError } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import {
  useInviteManagedProfileGuardian,
  useRemoveManagedProfileGuardian,
  type ManagedProfileGuardian,
} from "@/lib/queries/use-managed-profiles";
import { accountLabel } from "@/lib/sharing/account-access-view";
import { DEFAULT_TIMEZONE, isValidTimezone } from "@/lib/tz/format";

/**
 * Who else looks after this record, and how that changes.
 *
 * A managed profile may never be left with nobody looking after it. The
 * server enforces that (409 `managed_profile.guardian.required`, counting only
 * accepted, unexpired MANAGE grants); this panel says it before the click,
 * from the roster it is already showing. That is a courtesy: the roster can be
 * seconds stale, so the refusal stays wired through `grant-action-error.tsx`.
 *
 * Nobody ends their own access here: the route refuses a target grant whose
 * grantee is the caller. A Guardian steps away with "Hand back" in the
 * profile's own menu, which carries the same last-Guardian refusal. To see
 * this roster at all you are an active Guardian, so "one active Guardian"
 * always means "you".
 *
 * An invitation is minted PENDING and counts only once it is accepted; the
 * sentence for the only Guardian says so, because that is who it stops.
 */
export function ManagedProfileGuardians({
  profileId,
  profileName,
  roster,
}: {
  profileId: string;
  profileName: string;
  /** The resolved roster. The caller withholds this panel until it arrives. */
  roster: ManagedProfileGuardian[];
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const { user } = useAuth();
  // Both acts are gated on a fresh second factor; the dialog collects it and
  // the request goes out once more. A closed dialog changed nothing and says
  // nothing.
  const recentProof = useRecentProof({
    description: t("settings.reproof.descriptionChange"),
  });
  const invite = useInviteManagedProfileGuardian(recentProof.run);
  const remove = useRemoveManagedProfileGuardian(recentProof.run);

  const [identifier, setIdentifier] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [invited, setInvited] = useState<string | null>(null);

  const timezone = isValidTimezone(user?.timezone ?? "")
    ? (user?.timezone as string)
    : DEFAULT_TIMEZONE;
  const active = roster.filter((g) => g.state === "ACTIVE");
  const soleGuardian = active.length <= 1;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const value = identifier.trim();
    if (value.length === 0 || invite.isPending) return;
    setInvited(null);
    invite.mutate(
      {
        profileId,
        identifier: value,
        expiresAt: endOfDayIso(expiresOn, timezone),
      },
      {
        onSuccess: () => {
          setIdentifier("");
          setExpiresOn("");
          setInvited(value);
        },
      },
    );
  };

  return (
    <div data-slot="managed-profile-guardians" className="space-y-3">
      {recentProof.dialog}
      <ul
        data-slot="managed-profile-guardian-list"
        className="divide-border/70 divide-y"
      >
        {roster.map((guardian) => {
          const isSelf = guardian.account.id === user?.id;
          // A PENDING invitation can always be withdrawn: it confers nothing,
          // so ending it cannot strand the record. The floor only ever bites
          // on an ACTIVE row, and the only ACTIVE row that could be the last
          // one is the caller's own — which the route refuses anyway.
          const removable = !isSelf;
          const failed =
            remove.isError &&
            !(remove.error instanceof ReproofCancelledError) &&
            remove.variables?.grantId === guardian.grantId;
          return (
            <li
              key={guardian.grantId}
              data-slot="managed-profile-guardian"
              data-guardian-grant-id={guardian.grantId}
              data-guardian-state={guardian.state}
              className="space-y-2 py-2"
            >
              {/* ui-standards.md §11 inline action row. */}
              <div className="flex min-h-10 items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {accountLabel(guardian.account)}
                    {isSelf ? ` ${t("recordSharing.managed.guardianYou")}` : ""}
                  </p>
                  <p className="text-muted-foreground truncate text-xs">
                    {guardian.state === "ACTIVE" && guardian.acceptedAt
                      ? t("recordSharing.managed.guardianSince", {
                          date: fmt.dateTime(new Date(guardian.acceptedAt)),
                        })
                      : t("recordSharing.managed.guardianPending", {
                          date: fmt.dateTime(new Date(guardian.invitedAt)),
                        })}
                  </p>
                </div>
                {removable && (
                  <RowMenu
                    label={t("settings.tokenList.menuLabel", {
                      name: accountLabel(guardian.account),
                    })}
                    slot="managed-profile-guardian"
                    remove={{
                      label: t("recordSharing.managed.guardianRemove"),
                      title: t("recordSharing.managed.guardianRemoveTitle", {
                        name: accountLabel(guardian.account),
                      }),
                      body: t(
                        guardian.state === "PENDING"
                          ? "recordSharing.managed.guardianWithdrawBody"
                          : "recordSharing.managed.guardianRemoveBody",
                        {
                          name: accountLabel(guardian.account),
                          profile: profileName,
                        },
                      ),
                      pending: remove.isPending,
                      onConfirm: () =>
                        remove.mutate({
                          profileId,
                          grantId: guardian.grantId,
                        }),
                    }}
                  />
                )}
              </div>
              {failed && (
                <GrantActionAlert
                  grantId={guardian.grantId}
                  message={t(
                    grantActionErrorKey(remove.error, "removeGuardian"),
                  )}
                  retrying={remove.isPending}
                  onRetry={() =>
                    remove.mutate({ profileId, grantId: guardian.grantId })
                  }
                />
              )}
            </li>
          );
        })}
      </ul>

      {soleGuardian && (
        // Content, not meta: it is the reason a control somebody is looking
        // for is not on the screen.
        <p data-slot="managed-profile-sole-guardian" className="text-sm">
          {t("recordSharing.managed.soleGuardian", { name: profileName })}
        </p>
      )}

      <form
        onSubmit={submit}
        data-slot="managed-profile-guardian-invite"
        className="space-y-3"
      >
        <div className="space-y-1.5">
          <Label htmlFor={`managed-guardian-identifier-${profileId}`}>
            {t("recordSharing.managed.guardianInviteLabel")}
          </Label>
          <Input
            id={`managed-guardian-identifier-${profileId}`}
            data-slot="managed-profile-guardian-identifier"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder={t("recordSharing.invite.identifierPlaceholder")}
            autoComplete="off"
            maxLength={255}
          />
          <p className="text-muted-foreground text-xs">
            {t("recordSharing.invite.needsAccount")}
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`managed-guardian-expires-${profileId}`} optional>
            {t("recordSharing.invite.expiresLabel")}
          </Label>
          <DateField
            id={`managed-guardian-expires-${profileId}`}
            data-slot="managed-profile-guardian-expires"
            data-testid={`managed-guardian-expires-input-${profileId}`}
            value={expiresOn}
            onChange={setExpiresOn}
          />
        </div>
        {invite.isError && !(invite.error instanceof ReproofCancelledError) && (
          <p
            role="alert"
            data-slot="managed-profile-guardian-error"
            className="text-destructive text-sm"
          >
            {t(guardianInviteErrorKey(invite.error))}
          </p>
        )}
        {invited && (
          <p
            role="status"
            data-slot="managed-profile-guardian-invited"
            className="text-sm"
          >
            {t("recordSharing.managed.guardianInvited", { name: invited })}
          </p>
        )}
        <SettingsCardActions>
          <Button
            type="submit"
            size="sm"
            data-slot="managed-profile-guardian-submit"
            disabled={invite.isPending || identifier.trim().length === 0}
          >
            {invite.isPending
              ? t("recordSharing.managed.guardianInviting")
              : t("recordSharing.managed.guardianInvite")}
          </Button>
        </SettingsCardActions>
      </form>
    </div>
  );
}

/**
 * The message for a refused Guardian invitation.
 *
 * Six refusals, matched on their code. The route answers 404 twice, and the
 * two need different next steps: `sharing.invite.no_account` asks somebody to
 * check the spelling of a name, `managed_profile.not_found` says they are not
 * a Guardian of that profile any more. Branching on the status would collapse
 * them, so only the statuses with a single meaning fall back to the status: a
 * 429 (wait, whatever the code) and a 401 (the step-up gate).
 */
export function guardianInviteErrorKey(err: unknown): string {
  if (!(err instanceof ApiError)) return "recordSharing.managed.errorOffline";

  const code =
    typeof err.meta?.errorCode === "string" ? err.meta.errorCode : null;
  switch (code) {
    // There is deliberately NO arm for `managed_profile.guardian.self`. The
    // route declares one, and it cannot fire: `self_grant` needs the grantor
    // to equal the grantee, and the grantor here is the profile rather than
    // the caller — while naming the profile itself is caught one line earlier
    // as a managed invitee. Inviting yourself arrives as `duplicate`, which is
    // both true and the useful sentence. A client arm for a code the server
    // cannot send would be a branch nothing can reach.
    case "managed_profile.guardian.duplicate":
      return "recordSharing.managed.guardianErrorDuplicate";
    case "managed_profile.guardian.managed_invitee":
      return "recordSharing.managed.guardianErrorManagedInvitee";
    case "managed_profile.not_found":
      return "recordSharing.actionError.profileNotFound";
    case "sharing.invite.no_account":
      return "recordSharing.managed.guardianErrorNoAccount";
    default:
      break;
  }

  if (err.status === 429) return "recordSharing.managed.guardianErrorRateLimit";
  // The step-up gate this whole family carries. Not a failure — and it comes
  // in two shapes, because an account with no factor enrolled cannot clear it.
  if (err.status === 401) return stepUpErrorKey(err);
  return "recordSharing.managed.guardianErrorFailed";
}
