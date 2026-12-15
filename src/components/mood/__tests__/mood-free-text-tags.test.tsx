/**
 * The free-text tag field ("Tags, comma-separated") is the old way of
 * tagging an entry. A new entry takes tags from the structured picker only;
 * an entry that already carries free-text tags keeps the field in the edit
 * dialog, so they stay visible and editable. No data is migrated.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { readSource } from "@/__tests__/helpers/source-files";
import { I18nProvider } from "@/lib/i18n/context";
import { FreeTextTagsField } from "../free-text-tags-field";

const formSrc = readSource("src/components/mood/mood-form.tsx", [
  "export function MoodForm",
  "<MoodTagPicker",
]);
const listSrc = readSource("src/components/mood/mood-list.tsx", [
  "function submitEdit",
  "<FreeTextTagsField",
]);

function renderField(entryTags: string[], value: string): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <FreeTextTagsField
        entryTags={entryTags}
        value={value}
        onChange={() => {}}
      />
    </I18nProvider>,
  );
}

describe("free-text mood tags", () => {
  it("a new entry offers no free-text tag field", () => {
    expect(formSrc).not.toContain('t("mood.tagsHelp")');
    expect(formSrc).not.toContain('t("mood.tagsPlaceholder")');
    expect(formSrc).not.toContain("FreeTextTagsField");
    expect(formSrc).not.toMatch(/<Input[^>]*value=\{tagsInput\}/);
    // The structured picker stays the way in.
    expect(formSrc).toContain("<MoodTagPicker");
  });

  it("an entry without free-text tags shows no field", () => {
    expect(renderField([], "")).toBe("");
  });

  it("an entry with free-text tags shows them, editable", () => {
    const html = renderField(["walk", "rain"], "walk, rain");
    expect(html).toContain('id="edit-tags"');
    expect(html).toContain('value="walk, rain"');
    expect(html).toContain("Comma-separated");
  });

  it("the edit dialog gates the field on the entry it opened", () => {
    expect(listSrc).toMatch(
      /<FreeTextTagsField\s+entryTags=\{editing\.tags\}\s+value=\{editTagsInput\}\s+onChange=\{setEditTagsInput\}/,
    );
    expect(listSrc).not.toContain('id="edit-tags"');
    // The entry's tags still seed the field and still save from it.
    expect(listSrc).toContain('tagsInput: entry.tags.join(", ")');
    expect(listSrc).toContain("tags: tags.length > 0 ? tags : null");
  });
});
