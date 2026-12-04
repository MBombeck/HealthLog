"use client";

/**
 * v1.43 (#614) — screening hints from the life circumstances, in Settings →
 * Health profile → Medical history (under Checkups until v1.44). Low-dose CT
 * for lung cancer and the abdominal-aorta ultrasound, each with its status,
 * the reasons in the account's language and the rule's source and country.
 * A hint, never a reminder: nothing is scheduled here, and the one line under
 * the card says so. Resolved on the server; rendered as delivered.
 *
 * One row per hint: its name, whether it applies and why as the meta line,
 * and the rule's source as the link on the right.
 *
 * The card stays away until it has something to say: the person has said
 * something about smoking, or a hint already applies without it (the German
 * abdominal-aorta ultrasound is offered to every man from 65, smoker or not).
 * Before either, every hint would read "not enough information".
 */
import { useQuery } from "@tanstack/react-query";
import { Stethoscope } from "lucide-react";

import { SettingsCardHeader } from "@/components/settings/_card-header";
import {
  SettingsCardNote,
  SettingsCardWithNote,
} from "@/components/settings/_card-note";
import { InlineAction } from "@/components/ui/inline-action";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { SettingsCard } from "@/components/settings/settings-card";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import type { LifeCircumstancesDto } from "@/lib/profile/life-circumstances";
import { queryKeys } from "@/lib/query-keys";

export function ScreeningHintsCard() {
  const { t } = useTranslations();
  const query = useQuery({
    queryKey: queryKeys.lifeCircumstances(),
    queryFn: () =>
      apiGet<LifeCircumstancesDto>("/api/anamnesis/life-circumstances"),
  });
  const data = query.data;
  const tobacco = data?.sections.find((section) => section.key === "tobacco");
  if (!data) return null;
  const answeredTobacco = (tobacco?.facts.length ?? 0) > 0;
  const anySuggested = data.derived.screeningHints.some(
    (hint) => hint.status === "suggested",
  );
  if (!answeredTobacco && !anySuggested) return null;

  return (
    <SettingsCardWithNote>
      <SettingsCard flush data-slot="screening-hints-card">
        <SettingsCardHeader
          rows
          anchor="screening-hints"
          icon={Stethoscope}
          title={t("records.life.screening.cardTitle")}
        />
        <SettingRows>
          {data.derived.screeningHints.map((hint) => (
            <SettingRow
              key={hint.id}
              data-slot={`screening-hint-${hint.id}`}
              label={t(`records.life.screening.titles.${hint.id}`)}
              meta={[
                t(`records.life.screening.status.${hint.status}`),
                ...hint.reasonKeys.map((key) =>
                  t(`records.life.screening.reasons.${key}`),
                ),
              ].join(" ")}
              trailing={
                <InlineAction tone="muted" asChild>
                  <a
                    href={hint.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    {t("records.life.screening.source", {
                      source: hint.sourceLabel,
                    })}
                  </a>
                </InlineAction>
              }
            />
          ))}
        </SettingRows>
      </SettingsCard>
      <SettingsCardNote reason="operation" slot="screening-hints-note">
        {t("records.life.screening.noReminder")}
      </SettingsCardNote>
    </SettingsCardWithNote>
  );
}
