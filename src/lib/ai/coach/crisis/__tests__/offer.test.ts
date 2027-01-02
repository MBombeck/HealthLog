import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { forModel, underAnswer } from "@/lib/ai/coach/crisis/offer";
import { crisisOffer } from "@/lib/ai/coach/crisis/reply";
import { locales } from "@/lib/i18n/config";

describe("forModel", () => {
  it.each(locales)("%s: a model reads its answer without them", (locale) => {
    const request = new Request("http://localhost");
    const offer = crisisOffer({ request, locale, userLocale: locale });
    const answer = "I am here.\n\nAre you safe right now?";
    const content = answer + underAnswer(offer);
    expect(forModel({ role: "assistant", content })).toBe(answer);
    expect(forModel({ role: "assistant", content: answer })).toBe(answer);
    expect(forModel({ role: "user", content })).toBe(content);
  });

  it("knows the wording stored before a sentence was changed", () => {
    const content = `Buradayım.${underAnswer(
      "Şu anda zor bir dönemden geçiyorsanız buradan birine ulaşabilirsiniz:\n\nHat\n112",
    )}`;
    expect(forModel({ role: "assistant", content })).toBe("Buradayım.");
  });
});
