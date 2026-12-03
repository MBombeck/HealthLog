"use client";

import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { LogInjectionSiteDialog } from "@/components/medications/log-injection-site-dialog";
import { apiPost } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";
import { invalidateKeys, medicationDependentKeys } from "@/lib/query-keys";

/**
 * The post-dose injection-site prompt, shared by every surface with a
 * "Taken" button (the cards, the table row, the detail page). It opens after
 * a taken dose when the server offers sites for the medication
 * (`offeredInjectionSites`, resolved server-side) and PATCHes the chosen site
 * onto the intake it just wrote. Skipping records no site; the dose stays.
 *
 * Wire `onRecorded` into `useMedicationIntake` and render `dialog`.
 */
export function useInjectionSitePrompt(
  medication: { name: string; offeredInjectionSites?: string[] | null },
  history: ReadonlyArray<InjectionSiteKey> = [],
): {
  onRecorded: (eventId: string | undefined, skipped: boolean) => void;
  dialog: ReactNode;
} {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [intakeId, setIntakeId] = useState<string | null>(null);
  const sites = (medication.offeredInjectionSites ?? []) as InjectionSiteKey[];

  async function confirm(site: InjectionSiteKey) {
    if (!intakeId) return;
    // Keep the dialog open until the write resolves; on failure toast and
    // re-throw so the dialog keeps the chosen site.
    try {
      await apiPost("/api/medications/intake", {
        intakeId,
        status: "taken",
        injectionSite: site,
      });
    } catch (err) {
      showErrorToast(t("medications.logInjectionSiteSaveFailed"), {
        cause: err,
      });
      throw err;
    }
    await invalidateKeys(queryClient, medicationDependentKeys);
    setIntakeId(null);
  }

  return {
    onRecorded: (eventId, skipped) => {
      if (!skipped && sites.length > 0 && eventId) setIntakeId(eventId);
    },
    dialog:
      sites.length > 0 ? (
        <LogInjectionSiteDialog
          open={intakeId !== null}
          medicationName={medication.name}
          sites={sites}
          history={history}
          onConfirm={confirm}
          onSkip={() => setIntakeId(null)}
        />
      ) : null,
  };
}
