/**
 * The doctor report's switch asks before it cuts open share links down to
 * their documents, and only then. No DOM in the unit environment, so the row
 * hands its handler out and the test calls it: what counts is whether the
 * write goes out.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";
import type { ModuleKey } from "@/lib/modules/registry";

const mutate = vi.fn();
const fetchQuery = vi.fn();
const handlers = new Map<ModuleKey, (next: boolean) => void>();

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ fetchQuery }),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/hooks/use-ai-capability", () => ({
  useAiCapability: () => ({ available: true, reason: null }),
}));
vi.mock("@/hooks/use-module-toggle", () => ({
  useModuleToggle: () => ({ mutate, isPending: false }),
  useModuleEnabledState: () => () => true,
}));
vi.mock("@/components/settings/module-toggle-row", () => ({
  ModuleToggleRow: ({
    moduleKey,
    onToggle,
  }: {
    moduleKey: ModuleKey;
    onToggle: (next: boolean) => void;
  }) => {
    handlers.set(moduleKey, onToggle);
    return null;
  },
}));

import { useModuleSwitches } from "../module-switch";

function Rows() {
  const { row, dialog } = useModuleSwitches();
  return (
    <>
      {row("doctorReport")}
      {row("labs")}
      {dialog}
    </>
  );
}

async function flip(key: ModuleKey, next: boolean) {
  renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <Rows />
    </I18nProvider>,
  );
  handlers.get(key)?.(next);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the doctor report switch", () => {
  beforeEach(() => {
    mutate.mockClear();
    fetchQuery.mockReset();
  });

  it("does not switch off by itself while a share link is active", async () => {
    fetchQuery.mockResolvedValue([{ active: false }, { active: true }]);
    await flip("doctorReport", false);
    expect(fetchQuery).toHaveBeenCalledTimes(1);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("asks as well when the links could not be read", async () => {
    fetchQuery.mockRejectedValue(new Error("offline"));
    await flip("doctorReport", false);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("switches off at once when no link is active", async () => {
    fetchQuery.mockResolvedValue([{ active: false }]);
    await flip("doctorReport", false);
    expect(mutate).toHaveBeenCalledWith({
      key: "doctorReport",
      enabled: false,
    });
  });

  it("never asks for switching on, nor for another module", async () => {
    await flip("doctorReport", true);
    await flip("labs", false);
    expect(fetchQuery).not.toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledTimes(2);
  });
});
