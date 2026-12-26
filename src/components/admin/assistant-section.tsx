"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";

import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { CardQueryBody } from "@/components/settings/_card-query-body";
import { useTranslations } from "@/lib/i18n/context";
import {
  aiInputDependentKeys,
  invalidateKeys,
  queryKeys,
} from "@/lib/query-keys";
import { SettingsToggle } from "./_shared";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import {
  SettingsCardNote,
  SettingsCardWithNote,
} from "@/components/settings/_card-note";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import {
  REASONING_ADMIN_KEYS,
  REASONING_LEVEL_LABEL_KEYS,
  REASONING_MAX_EFFORTS,
  type ReasoningMaxEffort,
} from "@/lib/ai/reasoning/levels";

/**
 * Operator-side panel for the five assistant switches, and (v1.41) the two
 * reasoning controls: whether models may think before they answer at all,
 * and the highest depth a person may choose. Background jobs follow the
 * same switch; there is no separate one.
 *
 * The five switches: The master stops
 * every AI feature; four sub-switches each stop one cost or egress profile:
 * the Coach, the daily briefing, status notes (per-reading notes, workout
 * notes, reaction lines) and reading documents (the vault, lab scans,
 * medication extraction). A switch stops AI work and hides AI text; data,
 * charts and scores keep loading either way.
 *
 * UX:
 *   - One card of rows, the master switch first. When it is off, the other
 *     rows stay rendered and disabled, so the operator sees which of them
 *     are individually flipped before turning the master back on.
 *   - Optimistic flip + server confirm via `useMutation`; failure
 *     surfaces a toast and reverts the in-flight toggle by
 *     re-invalidating the read query.
 */

interface AssistantFlagsResponse {
  raw: {
    assistantEnabled: boolean;
    assistantCoachEnabled: boolean;
    assistantBriefingEnabled: boolean;
    assistantInsightStatusEnabled: boolean;
    assistantDocumentAiEnabled: boolean;
  };
  resolved: {
    enabled: boolean;
    coach: boolean;
    briefing: boolean;
    insightStatus: boolean;
    documentAi: boolean;
  };
  /** v1.41 — the operator's reasoning controls; absent before v1.41. */
  reasoning?: { enabled: boolean; maxEffort: ReasoningMaxEffort };
}

/** What the route accepts: any of the switches, and the reasoning pair. */
type AssistantFlagsPatch = Partial<AssistantFlagsResponse["raw"]> & {
  aiReasoningEnabled?: boolean;
  aiReasoningMaxEffort?: ReasoningMaxEffort;
};

function useAssistantFlags() {
  return useQuery({
    queryKey: queryKeys.adminAssistantFlags(),
    queryFn: async () => {
      return apiGet<AssistantFlagsResponse>(
        "/api/admin/settings/assistant-flags",
      );
    },
  });
}

function useUpdateAssistantFlags() {
  const client = useQueryClient();
  const { t } = useTranslations();
  return useMutation({
    mutationFn: async (
      patch: AssistantFlagsPatch,
    ): Promise<AssistantFlagsResponse> => {
      return apiPut<AssistantFlagsResponse>(
        "/api/admin/settings/assistant-flags",
        patch,
      );
    },
    onSuccess: (data) => {
      client.setQueryData(queryKeys.adminAssistantFlags(), data);
      // Every record's resolved AI capabilities ride the account payload,
      // which is the only thing the web reads them from; bust it so the
      // operator sees the change within the session.
      void invalidateKeys(client, aiInputDependentKeys);
      toast.success(t("common.saved"));
    },
    onError: (err) => {
      showErrorToast(localizedApiError(err, t, "admin.settingsSaveError"), {
        cause: err,
      });
      client.invalidateQueries({
        queryKey: queryKeys.adminAssistantFlags(),
      });
    },
  });
}

export function AssistantSection() {
  const { t } = useTranslations();
  const flagsQuery = useAssistantFlags();
  const mutation = useUpdateAssistantFlags();

  const data = flagsQuery.data;
  const raw = data?.raw;
  const masterOn = raw?.assistantEnabled === true;
  const disabledSubs = !masterOn || mutation.isPending;
  // The reasoning pair renders only with its stored answer, never a guess.
  const reasoning = data?.reasoning;

  return (
    <SettingsCardWithNote>
      <SettingsCard flush>
        <SettingsCardHeader
          rows
          icon={Sparkles}
          title={t("admin.assistant.title")}
        />
        <CardQueryBody flush query={flagsQuery} slot="admin-assistant">
          {raw && (
            <SettingRows>
              <SettingsToggle
                label={t("admin.assistant.master.title")}
                checked={raw.assistantEnabled}
                onCheckedChange={(checked) =>
                  mutation.mutate({ assistantEnabled: checked })
                }
                disabled={mutation.isPending}
              />
              <SettingsToggle
                label={t("admin.assistant.coach.title")}
                checked={raw.assistantCoachEnabled}
                onCheckedChange={(checked) =>
                  mutation.mutate({ assistantCoachEnabled: checked })
                }
                disabled={disabledSubs}
              />
              <SettingsToggle
                label={t("admin.assistant.briefing.title")}
                checked={raw.assistantBriefingEnabled}
                onCheckedChange={(checked) =>
                  mutation.mutate({ assistantBriefingEnabled: checked })
                }
                disabled={disabledSubs}
              />
              <SettingsToggle
                label={t("admin.assistant.insightStatus.title")}
                checked={raw.assistantInsightStatusEnabled}
                onCheckedChange={(checked) =>
                  mutation.mutate({ assistantInsightStatusEnabled: checked })
                }
                disabled={disabledSubs}
              />
              <SettingsToggle
                label={t("admin.assistant.documentAi.title")}
                checked={raw.assistantDocumentAiEnabled}
                onCheckedChange={(checked) =>
                  mutation.mutate({ assistantDocumentAiEnabled: checked })
                }
                disabled={disabledSubs}
              />
              {/* Reasoning: allowed at all, and how deep at most. */}
              {reasoning && (
                <>
                  <SettingsToggle
                    label={t(REASONING_ADMIN_KEYS.enabled)}
                    checked={reasoning.enabled}
                    onCheckedChange={(checked) =>
                      mutation.mutate({ aiReasoningEnabled: checked })
                    }
                    disabled={disabledSubs}
                  />
                  <SettingRow
                    label={t(REASONING_ADMIN_KEYS.max)}
                    labelFor="admin-reasoning-max"
                    trailing={
                      <RowValueSelect
                        id="admin-reasoning-max"
                        data-slot="admin-reasoning-max"
                        value={reasoning.maxEffort}
                        disabled={disabledSubs || !reasoning.enabled}
                        onChange={(e) =>
                          mutation.mutate({
                            aiReasoningMaxEffort: e.target
                              .value as ReasoningMaxEffort,
                          })
                        }
                      >
                        {REASONING_MAX_EFFORTS.map((effort) => (
                          <option key={effort} value={effort}>
                            {t(REASONING_LEVEL_LABEL_KEYS[effort])}
                          </option>
                        ))}
                      </RowValueSelect>
                    }
                  />
                </>
              )}
            </SettingRows>
          )}
        </CardQueryBody>
      </SettingsCard>
      <SettingsCardNote reason="operation" slot="admin-assistant-note">
        {t("admin.assistant.description")}
      </SettingsCardNote>
    </SettingsCardWithNote>
  );
}
