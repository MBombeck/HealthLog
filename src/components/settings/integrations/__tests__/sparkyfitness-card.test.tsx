import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { queryKeys } from "@/lib/query-keys";

const invalidateSpy = vi.fn();
const capturedOnSuccess: Array<() => void> = [];

vi.mock("@tanstack/react-query", () => ({
  useMutation: ({ onSuccess }: { onSuccess?: () => void }) => {
    if (onSuccess) capturedOnSuccess.push(onSuccess);
    return { mutate: vi.fn(), isPending: false };
  },
  useQueryClient: () => ({ invalidateQueries: invalidateSpy }),
}));

let lastCardProps: IntegrationCardProps | null = null;
vi.mock("../integration-card", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../integration-card")>();
  return {
    ...actual,
    IntegrationCard: (props: IntegrationCardProps) => {
      lastCardProps = props;
      return createElement(actual.IntegrationCard, props);
    },
  };
});

import { I18nProvider } from "@/lib/i18n/context";
import type { IntegrationCardProps } from "../integration-card";
import { SparkyFitnessCard } from "../sparkyfitness-card";
import type { IntegrationStatusViewModel } from "../shared";
import { healthFixture } from "./health-fixture";

function render(
  viewModel?: Partial<IntegrationStatusViewModel>,
  moduleOff = false,
) {
  capturedOnSuccess.length = 0;
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <SparkyFitnessCard
        moduleOff={moduleOff}
        viewModel={
          viewModel
            ? ({
                integration: "sparkyfitness",
                ...viewModel,
              } as IntegrationStatusViewModel)
            : undefined
        }
      />
    </I18nProvider>,
  );
}

function menuIds(): string[] {
  return (lastCardProps?.menu ?? []).map((item) => item.id);
}

describe("SparkyFitnessCard on the shared card", () => {
  it("shows address + read-only API key form and setup guide while disconnected", () => {
    const html = render({ connected: false, configured: false, health: null });
    expect(html).toContain('data-state="not_connected"');
    expect(html).toContain('id="sparkyfitness-url"');
    expect(html).toContain('id="sparkyfitness-api-key"');
    expect(html).toContain('data-testid="sparkyfitness-connect"');
    expect(html).toContain('data-testid="sparkyfitness-setup-guide"');
  });

  it("keeps sync, test, nutrition view link and disconnect in the menu when connected", () => {
    render({
      connected: true,
      configured: true,
      health: healthFixture(),
    });
    expect(menuIds()).toEqual([
      "sync",
      "test",
      "view-data",
      "credentials",
      "setup-guide",
      "disconnect",
    ]);
    const viewData = lastCardProps?.menu?.find((i) => i.id === "view-data");
    expect(viewData?.href).toBe("/insights/nutrients");
    const disconnect = lastCardProps?.menu?.find((i) => i.id === "disconnect");
    expect(disconnect?.destructive).toBe(true);
    expect(disconnect?.confirm?.title).toBeTruthy();
  });

  it("offers only the removal while the nutrients module is off", () => {
    const html = render(
      {
        connected: true,
        configured: true,
        health: healthFixture({
          state: "action_required",
          action: "reconnect",
        }),
      },
      true,
    );
    expect(html).toContain('data-testid="sparkyfitness-menu"');
    expect(html).not.toContain('data-action="reconnect"');
    expect(
      render({ connected: false, configured: false, health: null }, true),
    ).not.toContain("sparkyfitness-form");
  });

  it("disconnect invalidates integrationsStatus and nutrientsRoot", () => {
    render({ connected: true, configured: true, health: healthFixture() });
    invalidateSpy.mockClear();
    // Disconnect is the first mutation declared by SparkyFitnessCard.
    capturedOnSuccess[0]?.();
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.integrationsStatus(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: queryKeys.nutrientsRoot(),
    });
  });

  it("names the operator approval requirement and hides sync/test for unapproved private origins", () => {
    const html = render({
      connected: true,
      configured: true,
      health: healthFixture({
        state: "degraded",
        reason: "provider_errors",
        since: "2026-10-14T18:40:00.000Z",
        diagnostics: {
          ledgerState: "error_transient",
          failingLegs: ["sync"],
          failingSince: "2026-10-14T18:40:00.000Z",
          lastAttemptAt: "2026-10-15T09:15:00.000Z",
          verdict: "failing",
          recentCalls: [
            {
              endpoint: "sync",
              status: "persistent",
              at: "2026-10-15T09:15:00.000Z",
              errorCode: "private_origin_not_approved",
            },
          ],
        },
      }),
    });

    expect(html).toContain(
      'data-testid="sparkyfitness-private-operator-required"',
    );
    expect(menuIds()).not.toContain("sync");
    expect(menuIds()).not.toContain("test");
    expect(menuIds()).toContain("disconnect");
  });
});
