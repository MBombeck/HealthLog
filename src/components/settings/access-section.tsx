"use client";

import { PageFoot } from "@/components/layout/page-foot";
import { AccessHistory } from "@/components/settings/access/access-history";
import { HandoverDecisionCard } from "@/components/settings/access/handover-decision";
import { GrantsGivenCard } from "@/components/settings/access/grants-given-card";
import { GrantsReceivedCard } from "@/components/settings/access/grants-received-card";
import {
  ManagedProfileCard,
  managedProfilesOf,
} from "@/components/settings/access/managed-profile-card";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";

/**
 * Settings, "Shared access": who can open this health record, and whose
 * records this account can open. Both directions stand in one column, because
 * split across two pages they would be two half-answers.
 *
 *   1. Who can open mine, with the invitation as the card's action.
 *   2. What I can open.
 *   3. The profiles I look after: records without a login of their own.
 *   4. What is over (ended access, who opened the record when), one row that
 *      opens a sheet.
 *
 * The page shows the state; every act opens its own sheet. How sharing works
 * is the documentation's to explain, one link at the foot.
 *
 * Distinct from the sharing links under Health record, which hand a report to
 * a clinician for a while: this is about another account being able to open
 * the live record.
 *
 * Every card reads and writes routes that refuse while the browser acts on
 * somebody else's record, and the section is unreachable in that state: a
 * delegate who could invite or widen would be handing on access nobody
 * granted them.
 */
/** The one explanation of how sharing a record works. */
const SHARING_GUIDE_URL = "https://docs.healthlog.dev/guides/shared-access/";

export function AccessSection() {
  const { t } = useTranslations();
  const { user } = useAuth();
  const profiles = managedProfilesOf(user?.accountAccess?.accounts);
  return (
    <div className="space-y-4">
      {/* v1.42 (#959) — only for an account that claimed a managed profile
          and has not decided its former Guardians' access yet; it comes first
          because it is the one open question on this page. */}
      <HandoverDecisionCard />
      <GrantsGivenCard />
      <GrantsReceivedCard managedIds={profiles.map((p) => p.accountId)} />
      <ManagedProfileCard profiles={profiles} />
      <AccessHistory />
      <PageFoot
        links={[
          {
            href: SHARING_GUIDE_URL,
            label: t("recordSharing.guideLink"),
            slot: "sharing-guide-link",
          },
        ]}
      />
    </div>
  );
}
