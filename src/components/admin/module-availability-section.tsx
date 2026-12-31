"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";

import { SettingsCard } from "@/components/settings/settings-card";
import { ModuleGroupRows } from "@/components/settings/module-group-rows";
import { ModuleToggleRow } from "@/components/settings/module-toggle-row";
import { CardQueryBody } from "@/components/settings/_card-query-body";
import { useTranslations } from "@/lib/i18n/context";
import {
  aiInputDependentKeys,
  invalidateKeys,
  queryKeys,
} from "@/lib/query-keys";
import {
  MODULE_GROUPS_WITH_REST,
  listedModuleGroups,
} from "@/lib/modules/groups";
import { SWITCH_OWNED_MODULE_KEYS } from "@/lib/modules/registry";
import type { ModuleKey } from "@/lib/modules/registry";
import {
  useAssistantFlags,
  useUpdateAssistantFlags,
} from "@/lib/queries/use-assistant-flags";
import { apiGet, apiPatch } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { QueryErrorRow } from "@/components/ui/query-error-row";

/**
 * v1.18.0 — operator-side panel for server-wide module availability, the
 * SECOND layer of the two-layer module model. A module turned off here is
 * off for EVERY account regardless of personal preference — mirroring how
 * the assistant master flag sits above the per-user coach opt-out.
 *
 * Core domains (weight, blood pressure, pulse, medications) are NOT module
 * keys and never appear here; the gate keeps them always-on structurally.
 *
 * The rows are those of the person's Modules page, with the modules that have
 * their switch on a settings page of their own as one more group.
 *
 * UX mirrors the assistant-flags card: one row per module, optimistic flip + server confirm via `useMutation`, with a
 * failure toast that reverts by re-invalidating the read query.
 */

type AvailabilityMap = Record<ModuleKey, boolean>;

interface ModuleAvailabilityResponse {
  availability: AvailabilityMap;
}

function useModuleAvailability() {
  return useQuery({
    queryKey: queryKeys.adminModuleAvailability(),
    queryFn: async () => {
      return apiGet<ModuleAvailabilityResponse>(
        "/api/admin/settings/module-availability",
      );
    },
  });
}

function useUpdateModuleAvailability() {
  const client = useQueryClient();
  const { t } = useTranslations();
  return useMutation({
    mutationFn: async (
      patch: Partial<AvailabilityMap>,
    ): Promise<ModuleAvailabilityResponse> => {
      return apiPatch<ModuleAvailabilityResponse>(
        "/api/admin/settings/module-availability",
        patch,
      );
    },
    onSuccess: (data) => {
      client.setQueryData(queryKeys.adminModuleAvailability(), data);
      // The resolved `/api/auth/me` module map depends on this operator
      // layer; bust it so the operator sees the change within the session.
      void invalidateKeys(client, aiInputDependentKeys);
      toast.success(t("common.saved"));
    },
    onError: (err) => {
      showErrorToast(localizedApiError(err, t, "admin.modules.saveError"), {
        cause: err,
      });
      client.invalidateQueries({
        queryKey: queryKeys.adminModuleAvailability(),
      });
    },
  });
}

export function ModuleAvailabilitySection() {
  const { t } = useTranslations();
  const availabilityQuery = useModuleAvailability();
  const mutation = useUpdateModuleAvailability();
  // The Coach has one operator switch, the assistant's. This row reads and
  // writes that one instead of a second copy (`SWITCH_OWNED_MODULE_KEYS`).
  const flagsQuery = useAssistantFlags();
  const flagsMutation = useUpdateAssistantFlags();

  const availability = availabilityQuery.data?.availability;
  const flags = flagsQuery.data?.raw;

  // An explicit `false` from the operator layer is the only thing that turns
  // a module off.
  const isOn = (key: ModuleKey) =>
    (SWITCH_OWNED_MODULE_KEYS.includes(key)
      ? flags?.assistantCoachEnabled
      : undefined) ?? availability?.[key] !== false;

  return (
    <SettingsCard
      as="section"
      flush
      aria-label={t("admin.section.module-availability.title")}
    >
      <CardQueryBody flush query={availabilityQuery} slot="admin-modules">
        {availability && (
          <ModuleGroupRows
            groups={listedModuleGroups(MODULE_GROUPS_WITH_REST)}
            isOn={isOn}
            renderRow={(key) => {
              if (SWITCH_OWNED_MODULE_KEYS.includes(key)) {
                return (
                  <ModuleToggleRow
                    moduleKey={key}
                    enabled={isOn(key)}
                    disabledReason={
                      flags && !flags.assistantEnabled
                        ? t("admin.modules.assistantOff")
                        : undefined
                    }
                    pending={!flags || flagsMutation.isPending}
                    onToggle={(next) =>
                      flagsMutation.mutate({ assistantCoachEnabled: next })
                    }
                  />
                );
              }
              return (
                <ModuleToggleRow
                  moduleKey={key}
                  enabled={isOn(key)}
                  pending={mutation.isPending}
                  onToggle={(next) =>
                    mutation.mutate({ [key]: next } as Partial<AvailabilityMap>)
                  }
                />
              );
            }}
          />
        )}
        {flagsQuery.isError && (
          <div className="px-4 py-2 md:px-6">
            <QueryErrorRow
              inset
              error={flagsQuery.error}
              onRetry={() => void flagsQuery.refetch()}
            />
          </div>
        )}
      </CardQueryBody>
    </SettingsCard>
  );
}
