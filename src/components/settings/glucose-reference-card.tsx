"use client";

import { CONFIRM_SAVED } from "@/lib/api/mutation-feedback";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Droplet } from "lucide-react";

import { SwitchRow } from "@/components/ui/switch-row";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { CardQueryBody } from "@/components/settings/_card-query-body";
import {
  SettingsCardNote,
  SettingsCardWithNote,
} from "@/components/settings/_card-note";
import { InlineAction } from "@/components/ui/inline-action";
import { SettingRows } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiGet, apiPatch } from "@/lib/api/api-fetch";

/**
 * Glucose reference band — the web control for the declared diabetes opt-in
 * (`GET/PATCH /api/auth/me/diabetes`).
 *
 * WHY IT LIVES ON TARGETS
 * -----------------------
 * The flag answers exactly the question this page answers — "which range is my
 * reading judged against" — and the page already owns the four glucose target
 * rows. Putting it anywhere else would split one concept across two surfaces.
 * The card sits ABOVE the per-metric editor because the two controls are
 * ordered: this one picks the default band, a per-metric override below then
 * beats it (`src/lib/targets/glucose-targets.ts`).
 *
 * WHAT IT DOES NOT DO
 * -------------------
 * The flag is a display preference, never a diagnosis, and is never inferred
 * from a reading. It selects the band the glucose surfaces and the Coach's
 * reference grounding read; the app takes no clinical action on it. The one
 * line under the card says so at the point of the switch; what the two bands
 * are is the documentation's to explain, behind the link that ends the line.
 *
 * Note: `GET /api/user/thresholds` (the editor below) reports the general
 * bands regardless of this flag — the flag resolves in the targets pipeline
 * (`src/lib/targets/build-response.ts`), which is why the mutation invalidates
 * `insightsTargets()` rather than `userThresholds()`.
 */

/** How glucose readings are judged, for the one link under the card. */
const GLUCOSE_GUIDE_URL =
  "https://docs.healthlog.dev/methodology/glucose-clinical/";

interface DiabetesPrefShape {
  hasDiabetes: boolean;
}

export function GlucoseReferenceCard() {
  const { t } = useTranslations();
  const queryClient = useQueryClient();

  const pref = useQuery({
    queryKey: queryKeys.diabetesPref(),
    queryFn: async () => apiGet<DiabetesPrefShape>("/api/auth/me/diabetes"),
  });

  const toggle = useMutation({
    meta: CONFIRM_SAVED,
    mutationFn: async (hasDiabetes: boolean) =>
      apiPatch<DiabetesPrefShape>("/api/auth/me/diabetes", { hasDiabetes }),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.diabetesPref(), next);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.insightsTargets(),
      });
    },
  });

  return (
    <SettingsCardWithNote>
      <SettingsCard flush>
        <SettingsCardHeader
          rows
          anchor="glucose-reference"
          icon={Droplet}
          title={t("settings.glucoseReference.title")}
        />
        <CardQueryBody flush query={pref} slot="glucose-reference">
          {pref.data && (
            <SettingRows>
              <SwitchRow
                label={t("settings.glucoseReference.enable")}
                id="glucose-reference-diabetes"
                checked={pref.data.hasDiabetes}
                disabled={toggle.isPending}
                onCheckedChange={(v) => toggle.mutate(v)}
              />
            </SettingRows>
          )}
        </CardQueryBody>
        {toggle.isError ? (
          <p
            className="text-destructive border-border/70 border-t px-4 py-2 text-sm md:px-6"
            role="alert"
          >
            {t("settings.glucoseReference.error")}
          </p>
        ) : null}
      </SettingsCard>
      <SettingsCardNote reason="safety" slot="glucose-reference-disclaimer">
        {t("settings.glucoseReference.disclaimer")}{" "}
        <InlineAction tone="foreground" className="underline" asChild>
          <a
            href={GLUCOSE_GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-slot="glucose-reference-guide-link"
          >
            {t("settings.glucoseReference.guideLink")}
          </a>
        </InlineAction>
      </SettingsCardNote>
    </SettingsCardWithNote>
  );
}
