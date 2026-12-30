"use client";

import { useState } from "react";
import { UserRoundCog } from "lucide-react";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { ManagedProfileCreateForm } from "@/components/settings/access/managed-profile-create-form";
import { ManagedProfileRow } from "@/components/settings/access/managed-profile-row";
import { SheetActions } from "@/components/settings/access/sheet-actions";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCardRowsFoot } from "@/components/settings/_card-rows-foot";
import { useRecentProof } from "@/components/settings/security-section/use-recent-proof";
import { Button } from "@/components/ui/button";
import {
  ResponsiveSheet,
  sheetBodyHasUnsavedInput,
} from "@/components/ui/responsive-sheet";
import { useTranslations } from "@/lib/i18n/context";
import { useDeleteManagedProfile } from "@/lib/queries/use-managed-profiles";
import { type AccountAccessEntry } from "@/lib/sharing/account-access-view";

/**
 * The records this account looks after: one row each, and the way to create
 * one.
 *
 * The list is not a read of its own. A Guardian's relationship to a managed
 * profile IS a MANAGE grant with the profile as grantor, so the profiles are
 * already the `managed` entries of `accountAccess.accounts` on
 * `GET /api/auth/me`, the list that paints the switcher. A second read would
 * disagree with it the first time a grant lapsed.
 *
 * One deletion mutation for the whole card, so `variables` says which profile
 * was refused; the row reads its failure off the mutation.
 */
export function ManagedProfileCard({
  profiles,
}: {
  profiles: AccountAccessEntry[];
}) {
  const { t } = useTranslations();
  // Ending a record is gated on a fresh second factor; the dialog collects it
  // and the deletion goes out once more.
  const recentProof = useRecentProof({
    description: t("settings.reproof.descriptionChange"),
  });
  const remove = useDeleteManagedProfile(recentProof.run);
  const [creating, setCreating] = useState(false);

  return (
    <SettingsCard flush data-slot="managed-profile-card">
      {recentProof.dialog}
      <SettingsCardHeader
        rows
        anchor="managed-profiles"
        icon={UserRoundCog}
        title={t("recordSharing.managed.title")}
      />
      {profiles.length > 0 && (
        <ul
          data-slot="managed-profile-list"
          className="divide-border/70 border-border/70 divide-y border-t"
        >
          {profiles.map((profile) => (
            <ManagedProfileRow
              key={profile.accountId}
              profile={profile}
              remove={remove}
            />
          ))}
        </ul>
      )}
      <SettingsCardRowsFoot>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-slot="managed-profile-create-open"
          onClick={() => setCreating(true)}
        >
          {t("recordSharing.managed.create")}
        </Button>
      </SettingsCardRowsFoot>
      <CreateProfileSheet open={creating} onOpenChange={setCreating} />
    </SettingsCard>
  );
}

function CreateProfileSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslations();
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("recordSharing.managed.create")}
      dirty={sheetBodyHasUnsavedInput}
      footer={<div ref={setFooter} className="flex w-full" />}
    >
      <div className="space-y-4">
        {/* Content, not meta: it is what somebody is taking on. */}
        <p data-slot="managed-profile-explainer" className="text-sm">
          {t("recordSharing.managed.explainer")}
        </p>
        <ManagedProfileCreateForm
          onCreated={(profile) => {
            toastWrittenOutcome(
              "success",
              t("recordSharing.managed.created", {
                name: profile.displayName ?? "",
              }),
            );
            onOpenChange(false);
          }}
          renderActions={({ disabled, pending, formId }) => (
            <SheetActions slot={footer}>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                form={formId}
                data-slot="managed-profile-create-submit"
                disabled={pending || disabled}
              >
                {pending
                  ? t("recordSharing.managed.creating")
                  : t("recordSharing.managed.create")}
              </Button>
            </SheetActions>
          )}
        />
      </div>
    </ResponsiveSheet>
  );
}

/**
 * The managed entries of the account payload, in the order the server sent
 * them.
 *
 * Exported and pure so the filter can be pinned: `recordKind` is server-
 * resolved presentation metadata, and a card that showed every shared record
 * here would offer a delete control for an adult's own account.
 */
export function managedProfilesOf(
  accounts: AccountAccessEntry[] | undefined,
): AccountAccessEntry[] {
  return (accounts ?? []).filter((entry) => entry.recordKind === "managed");
}
