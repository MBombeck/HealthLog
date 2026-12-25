import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import {
  storedDoseText,
  wordUnmeasuredDose,
} from "@/lib/medications/dose-wording";
import { isUnmeasuredDose, namedDose } from "@/lib/medications/dose-units";

describe("a dose in applications", () => {
  it.each(locales)("comes back from its words in %s", (locale) => {
    for (const dose of ["1 applications", "1.5 applications"]) {
      const worded = wordUnmeasuredDose(dose, locale);
      expect(worded).not.toContain("applications");
      expect(storedDoseText(worded)).toBe(dose);
    }
  });

  it("is read from the words a person types", () => {
    expect(storedDoseText("1 Anwendung")).toBe("1 applications");
    expect(storedDoseText("2 Anwendungen")).toBe("2 applications");
    expect(storedDoseText("1 application")).toBe("1 applications");
  });

  it("leaves every other text as it came", () => {
    for (const dose of [
      "5 mg",
      "2 sachets",
      "2,5 ml",
      "1 Anwendung abends",
      "nach Bedarf",
    ]) {
      expect(storedDoseText(dose)).toBe(dose);
      expect(wordUnmeasuredDose(dose, "de")).toBe(dose);
      expect(isUnmeasuredDose(dose)).toBe(false);
      expect(namedDose(dose)).toBe(dose);
    }
    expect(namedDose("1 applications")).toBeNull();
  });
});
