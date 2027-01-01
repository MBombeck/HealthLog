import v8 from "node:v8";
import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { screenModelOutput, warmOutboundScreen } from "../outbound-screen";
import corpus from "./reply-language.json";

const held = (text: string, ...medicationNames: string[]) =>
  screenModelOutput(text, "en", ["dose", "risk"], { medicationNames }).block;

/**
 * V8 ends the process when the machine code of all patterns fills the room it
 * has for it, sooner on arm64 than on the machines that run these tests. So
 * the size is measured and not the abort.
 *
 * vitest-isolate: in a shared process another file has compiled them already.
 */
describe("the room the patterns take", () => {
  const codeMB = () =>
    v8
      .getHeapSpaceStatistics()
      .filter((space) => space.space_name.includes("code"))
      .reduce((sum, space) => sum + space.space_used_size, 0) / 1e6;

  it("stays small in all languages and does not grow with the people", () => {
    const texts = locales.flatMap((locale) =>
      corpus.forbidden[locale].slice(0, 12),
    );
    const replies = (person: number) => {
      const name = `Medi${String.fromCharCode(97 + (person % 26))}xan`;
      for (const text of texts) held(text, `${name} ${person} mg`, "Eliquis");
      // Nothing in it stops the screen, so every pattern reads it.
      held(`You took ${name} on six of seven days – well done.`, name);
    };
    const before = codeMB();
    for (let person = 0; person < 3; person++) replies(person);
    const few = codeMB() - before;
    for (let person = 3; person < 26; person++) replies(person);
    const many = codeMB() - before;

    // Zero would mean that nothing was measured.
    expect(few).toBeGreaterThan(5);
    expect(many).toBeLessThan(30);
    expect(many - few).toBeLessThan(5);
  }, 60_000);

  it("lets other work in between while it compiles", async () => {
    let turns = 0;
    let done = false;
    const count = () => {
      turns++;
      if (!done) setImmediate(count);
    };
    setImmediate(count);
    await warmOutboundScreen();
    done = true;
    expect(turns).toBeGreaterThanOrEqual(locales.length);
  });
});
