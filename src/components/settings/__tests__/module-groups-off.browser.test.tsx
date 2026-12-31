/**
 * What a closed group of the module list says about its parts, on the three
 * pages that draw it: the one that is off by name, several as a number, and
 * their names while all are on. It follows the switches as they stand on
 * screen, and it is part of the row's accessible name.
 */
import { beforeEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { ModuleAvailabilitySection } from "@/components/admin/module-availability-section";
import { locales } from "@/lib/i18n/config";
import { MODULE_GROUPS } from "@/lib/modules/groups";
import type { ModuleKey } from "@/lib/modules/registry";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { authUser, renderWithApp } from "../../../../tests/browser/render";
import { ModulesSettingsForm } from "../managed-record/modules-form";
import { ModuleGroupRows } from "../module-group-rows";
import { ModulesSection } from "../modules-section";

const group = (id: string) =>
  document.querySelector<HTMLDetailsElement>(`[data-module-group="${id}"]`);
const summary = (id: string) => group(id)!.querySelector("summary")!;
const value = (id: string) =>
  summary(id).querySelector('[data-slot="disclosure-value"]')?.textContent;
const RECORD_PARTS =
  "Lab results, Imaging, Illness, Seizure diary, Vaccinations, Documents";

// The history entry remembers the open groups, and a test can end before the
// closing of its last one is written there.
beforeEach(() => window.history.replaceState(null, ""));

/** Opens the group, flips the switch in it and closes the group again. */
async function flip(id: string, switchId: string) {
  await userEvent.click(summary(id));
  expect(group(id)!.open).toBe(true);
  await userEvent.click(document.getElementById(switchId)!);
  // The element itself: a locator is built from the row's text, and the
  // switch is changing that text right now.
  summary(id).click();
  expect(group(id)!.open).toBe(false);
}

it("follows the person's own switches", async () => {
  const api = stubFetch();
  api.on("PATCH", "/api/auth/me/modules", {
    data: { modules: {}, updatedAt: "2026-01-01T00:00:00Z" },
  });
  await renderWithApp(<ModulesSection />, {
    user: { modules: { labs: false } },
  });
  await expect.poll(() => group("record")).toBeTruthy();
  expect(value("record")).toBe("Lab results off");
  await expect
    .element(summary("record"))
    .toHaveAccessibleName("Health record Lab results off");
  // Its title names the parts, so with both on there is nothing to add.
  expect(value("wellbeing")).toBeUndefined();

  api.on("GET", "/api/auth/me", {
    data: authUser({ modules: { labs: false, imaging: false } }),
  });
  await flip("record", "module-toggle-imaging");
  await expect.poll(() => value("record")).toBe("2 off");

  api.on("GET", "/api/auth/me", {
    data: authUser({ modules: { imaging: false } }),
  });
  await flip("record", "module-toggle-labs");
  await expect.poll(() => value("record")).toBe("Imaging off");

  api.on("GET", "/api/auth/me", { data: authUser({ modules: {} }) });
  await flip("record", "module-toggle-imaging");
  await expect.poll(() => value("record")).toBe(RECORD_PARTS);
});

it("follows the operator's switches, the Coach's own one too", async () => {
  const api = stubFetch();
  const url = "/api/admin/settings/module-availability";
  api.on("GET", url, { data: { availability: { mood: false } } });
  api.on("PATCH", url, {
    data: { availability: { mood: false, mentalHealth: false } },
  });
  api.on("GET", "/api/admin/settings/assistant-flags", {
    data: { raw: { assistantEnabled: true, assistantCoachEnabled: false } },
  });
  await renderWithApp(<ModuleAvailabilitySection />);
  await expect.poll(() => group("wellbeing")).toBeTruthy();
  expect(value("wellbeing")).toBe("Mood off");
  await expect.poll(() => value("rest")).toBe("Coach off");
  await flip("wellbeing", "module-toggle-mentalHealth");
  await expect.poll(() => value("wellbeing")).toBe("2 off");
});

it("follows a managed profile's switches before they are saved", async () => {
  stubFetch();
  const saved: unknown[] = [];
  await renderWithApp(
    <ModulesSettingsForm
      settings={{ modulePreferences: { labs: false, seizures: true } }}
      disabled={false}
      onSave={(patch: unknown) => saved.push(patch)}
      saveLabel="Save"
      error={null}
    />,
  );
  await expect.poll(() => group("record")).toBeTruthy();
  expect(value("record")).toBe("Lab results off");
  await flip("record", "managed-switch-imaging");
  await expect.poll(() => value("record")).toBe("2 off");
  await flip("record", "managed-switch-imaging");
  await flip("record", "managed-switch-labs");
  await expect.poll(() => value("record")).toBe(RECORD_PARTS);
  expect(saved).toEqual([]);
});

it.each(locales)("%s: names one part, counts several", async (locale) => {
  const off: ModuleKey[] = ["labs", "sleep", "glucose"];
  await renderWithApp(
    <ModuleGroupRows
      groups={MODULE_GROUPS}
      isOn={(key) => !off.includes(key)}
      renderRow={(key) => <p>{key}</p>}
    />,
    { locale },
  );
  await expect.poll(() => group("record")).toBeTruthy();
  const messages = (await import(`../../../../messages/${locale}.json`))
    .default;
  const one = value("record")!;
  expect(one).toContain(messages.modules.labs.label);
  expect(one).not.toContain(messages.modules.imaging.label);
  expect(one).not.toBe(messages.modules.labs.label);
  expect(value("measurements")).toMatch(/2/);
});
