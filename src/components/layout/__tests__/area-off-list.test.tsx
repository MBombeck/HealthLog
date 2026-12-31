import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-module-toggle", () => ({
  useModuleToggle: () => ({ mutate: vi.fn(), isPending: false }),
  useModuleEnabledState: () => () => true,
}));

import { I18nProvider } from "@/lib/i18n/context";
import { AreaOffList, modulesOfTypes } from "../area-off-list";

function render(props: Parameters<typeof AreaOffList>[0]) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <AreaOffList {...props} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  auth.user = {
    moduleAccess: {
      sleep: "disabled",
      workouts: "disabled",
      glucose: "enabled",
      labs: "unavailable",
      recovery: "not_granted",
    },
  };
});

describe("<AreaOffList>", () => {
  it("offers the switch once per area the holder switched off", () => {
    const html = render({
      types: ["SLEEP_DURATION", "WORKOUTS", "BLOOD_GLUCOSE", "WEIGHT"],
      modules: ["workouts"],
    });
    expect(html.match(/data-module="sleep"/g)).toHaveLength(1);
    expect(html.match(/data-module="workouts"/g)).toHaveLength(1);
    expect(html.match(/module-off-turn-on/g)).toHaveLength(2);
    expect(html).toContain("Sleep is switched off");
    expect(html).not.toContain('data-module="glucose"');
  });

  it("says nothing about an area the holder cannot switch on", () => {
    expect(render({ types: ["RESTING_HEART_RATE"], modules: ["labs"] })).toBe(
      "",
    );
  });

  it("maps the pseudo-types a source reports", () => {
    expect(modulesOfTypes(["MEDICATION_DOSE", "CYCLE_DAYS", "NEW"])).toEqual([
      "medications",
      "cycle",
    ]);
  });
});
