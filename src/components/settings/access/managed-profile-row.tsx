"use client";

import { useState } from "react";
import {
  ArrowRightLeft,
  FolderOutput,
  History,
  Pencil,
  UsersRound,
} from "lucide-react";

import {
  GrantActionAlert,
  grantActionErrorKey,
} from "@/components/settings/access/grant-action-error";
import { renounceCopy } from "@/components/settings/access/grants-received-card";
import { ManagedProfileActivity } from "@/components/settings/access/managed-profile-activity";
import { ManagedProfileEditForm } from "@/components/settings/access/managed-profile-edit-form";
import { ManagedProfileGuardians } from "@/components/settings/access/managed-profile-guardians";
import { ManagedProfileHandover } from "@/components/settings/access/managed-profile-handover";
import { OpenRecordButton } from "@/components/settings/access/open-record-button";
import { ReproofCancelledError } from "@/components/settings/security-section/use-recent-proof";
import { ConfirmDialog } from "@/components/ui/confirm-button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import {
  ResponsiveSheet,
  sheetBodyHasUnsavedInput,
} from "@/components/ui/responsive-sheet";
import { RowMenu } from "@/components/ui/row-menu";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { useRenounceGrant } from "@/lib/queries/use-account-grants";
import {
  useDeleteManagedProfile,
  useManagedProfileGuardians,
  type ManagedProfileGuardian,
} from "@/lib/queries/use-managed-profiles";
import { useAccountDeletionGrace } from "@/lib/queries/use-privacy-summary";
import {
  accountLabel,
  type AccountAccessEntry,
} from "@/lib/sharing/account-access-view";

type Panel = "edit" | "guardians" | "activity" | "handover";

/**
 * One profile somebody looks after: its name, the button that opens it, and a
 * menu with everything else. Each entry opens its own sheet.
 *
 * What depends on who looks after the profile waits for the roster: the
 * deletion states how many people lose the record, the handover proposes a
 * level per Guardian, and handing the own access back needs its grant id. A
 * roster that 404s is a profile this account is no longer a Guardian of; the
 * row stays without those entries. A roster that failed says so.
 */
export function ManagedProfileRow({
  profile,
  remove,
}: {
  profile: AccountAccessEntry;
  remove: ReturnType<typeof useDeleteManagedProfile>;
}) {
  const { t, tCount } = useTranslations();
  const { user } = useAuth();
  const guardians = useManagedProfileGuardians(profile.accountId);
  const grace = useAccountDeletionGrace();
  const renounce = useRenounceGrant();
  const [panel, setPanel] = useState<Panel>("edit");
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const [handingBack, setHandingBack] = useState(false);

  const name = accountLabel(profile);
  const roster = guardians.data;
  const ownGrant = roster?.find((g) => g.account.id === user?.id);
  const deleteFailed =
    remove.isError &&
    !(remove.error instanceof ReproofCancelledError) &&
    remove.variables === profile.accountId;
  const handBack = ownGrant
    ? renounceCopy(t, name, renounce.isPending, () =>
        renounce.mutate(ownGrant.grantId),
      )
    : null;

  const show = (next: Panel) => {
    setPanel(next);
    setDirty(false);
    setOpen(true);
  };
  const close = () => setOpen(false);
  const title: Record<Panel, string> = {
    edit: t("recordSharing.managed.editTitle", { name }),
    guardians: t("recordSharing.managed.guardiansTitle", { name }),
    activity: t("recordSharing.managedActivity.title", { name }),
    handover: t("recordSharing.managed.handover.title", { name }),
  };

  return (
    <li
      data-slot="managed-profile-row"
      data-managed-profile-id={profile.accountId}
      className="space-y-2 px-4 py-2 md:px-6"
    >
      <div className="flex min-h-10 items-center gap-3">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{name}</p>
        <div className="flex shrink-0 items-center gap-1">
          <OpenRecordButton accountId={profile.accountId} />
          <RowMenu
            label={t("settings.tokenList.menuLabel", { name })}
            slot="managed-profile"
            remove={
              roster && !grace.pending
                ? {
                    label: t("recordSharing.managed.delete"),
                    title: t("recordSharing.managed.deleteTitle", { name }),
                    body: deleteProfileBody({
                      t,
                      tCount,
                      name,
                      activeGuardians: activeGuardianCount(roster),
                      graceDays: grace.days ?? 0,
                    }),
                    pending: remove.isPending,
                    onConfirm: () => remove.mutate(profile.accountId),
                  }
                : undefined
            }
          >
            <DropdownMenuItem
              data-slot="managed-profile-edit"
              onSelect={() => show("edit")}
            >
              <Pencil aria-hidden="true" />
              {t("recordSharing.managed.edit")}
            </DropdownMenuItem>
            {roster ? (
              <DropdownMenuItem
                data-slot="managed-profile-guardians-open"
                onSelect={() => show("guardians")}
              >
                <UsersRound aria-hidden="true" />
                {t("recordSharing.managed.guardians")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              data-slot="managed-profile-activity-open"
              onSelect={() => show("activity")}
            >
              <History aria-hidden="true" />
              {t("recordSharing.history.title")}
            </DropdownMenuItem>
            {roster ? (
              <DropdownMenuItem
                data-slot="managed-profile-handover-open"
                onSelect={() => show("handover")}
              >
                <ArrowRightLeft aria-hidden="true" />
                {t("recordSharing.managed.handover.title", { name })}
              </DropdownMenuItem>
            ) : null}
            {handBack ? (
              <DropdownMenuItem
                data-slot="grant-renounce"
                disabled={handBack.pending}
                onSelect={() => setHandingBack(true)}
              >
                <FolderOutput aria-hidden="true" />
                {handBack.label}
              </DropdownMenuItem>
            ) : null}
          </RowMenu>
        </div>
      </div>
      {deleteFailed && (
        <GrantActionAlert
          grantId={profile.accountId}
          message={t(grantActionErrorKey(remove.error, "deleteProfile"))}
          retrying={remove.isPending}
          onRetry={() => remove.mutate(profile.accountId)}
        />
      )}
      {ownGrant && renounce.isError && (
        <GrantActionAlert
          grantId={ownGrant.grantId}
          message={t(grantActionErrorKey(renounce.error, "renounce"))}
          retrying={renounce.isPending}
          onRetry={() => renounce.mutate(ownGrant.grantId)}
        />
      )}
      {guardians.isError && (
        <QueryErrorRow
          inset
          error={guardians.error}
          onRetry={() => void guardians.refetch()}
        />
      )}
      {handBack ? (
        <ConfirmDialog
          open={handingBack}
          onOpenChange={setHandingBack}
          title={handBack.title}
          body={handBack.body}
          confirmLabel={handBack.label}
          destructive
          slot="grant-renounce"
          onConfirm={() => {
            setHandingBack(false);
            handBack.onConfirm();
          }}
        />
      ) : null}
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={title[panel]}
        // The edit form starts filled and says for itself; the others start
        // empty, and a handover link nobody copied counts as input.
        dirty={panel === "edit" ? dirty : sheetBodyHasUnsavedInput}
        footer={
          panel === "edit" || panel === "handover" ? (
            <div ref={setFooter} className="flex w-full" />
          ) : undefined
        }
      >
        {panel === "edit" && (
          <ManagedProfileEditForm
            profileId={profile.accountId}
            footerSlot={footer}
            onDirty={setDirty}
            onDone={close}
          />
        )}
        {panel === "guardians" && roster && (
          <ManagedProfileGuardians
            profileId={profile.accountId}
            profileName={name}
            roster={roster}
          />
        )}
        {panel === "activity" && (
          <ManagedProfileActivity profileId={profile.accountId} />
        )}
        {panel === "handover" && roster && (
          <ManagedProfileHandover
            profileId={profile.accountId}
            profileName={name}
            roster={roster}
            footerSlot={footer}
            onClose={close}
          />
        )}
      </ResponsiveSheet>
    </li>
  );
}

/**
 * How many people actually hold this record right now.
 *
 * ACTIVE only, which is the same rule `activeGuardianWhere` enforces
 * server-side: an invitation nobody has accepted confers nothing, and counting
 * it would tell somebody two people lose the record when one does.
 */
export function activeGuardianCount(
  roster: ManagedProfileGuardian[] | undefined,
): number {
  return (roster ?? []).filter((guardian) => guardian.state === "ACTIVE")
    .length;
}

/**
 * What deleting this profile does, as one paragraph.
 *
 * Exported and pure because the dialog it feeds only exists after a click and
 * an SSR render cannot see inside it — the same reason `revokeBody` is
 * exported from the grants card. The composition is the thing worth pinning.
 *
 * Three sentences, and the third is the one that is easy to leave out. The
 * delete route emits NO last-Guardian refusal, and that is not an oversight:
 * deleting the profile is the documented way out of the floor. A Guardian may
 * not strand a record with nobody looking after it, but they may end the
 * record. Saying so here is better than duplicating a refusal this route never
 * sends.
 */
export function deleteProfileBody({
  t,
  tCount,
  name,
  activeGuardians,
  graceDays = 0,
}: {
  t: (key: string, params?: Record<string, string | number>) => string;
  tCount: (
    baseKey: string,
    count: number,
    params?: Record<string, string | number>,
  ) => string;
  name: string;
  /** Taken from the roster read, never from a local counter. */
  activeGuardians: number;
  /**
   * The deletion grace window (`GET /api/settings/privacy-summary`). Above 0
   * the profile is locked and erased when it ends, and an admin can undo it
   * until then; 0 erases it at once.
   */
  graceDays?: number;
}): string {
  return [
    graceDays > 0
      ? t("recordSharing.managed.deleteBodyGrace", { name, days: graceDays })
      : t("recordSharing.managed.deleteBody", { name }),
    tCount("recordSharing.managed.deleteGuardians", activeGuardians, {
      count: activeGuardians,
    }),
    t("recordSharing.managed.deleteFloorNote"),
  ].join(" ");
}
