/**
 * The month and year jump on date fields where an old date is normal
 * (a date of birth, a diagnosis, a vaccination). The field's `range` sets
 * how far the calendar's selects reach; the calendar renders them as the
 * app's own `NativeSelect`.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import de from "../../../../messages/de.json";
import { calendarSpan } from "../date-field";
import { DateFieldCalendar } from "../date-field-calendar";

const NOW = new Date(2026, 11, 2, 12, 0, 0);

function renderCalendar(
  span: { startMonth: Date; endMonth: Date } | undefined,
  selected: Date,
  locale: "de" | "en" = "en",
): string {
  return renderToStaticMarkup(
    <I18nProvider
      initialLocale={locale}
      initialMessages={locale === "de" ? de : undefined}
    >
      <DateFieldCalendar
        appLocale={locale}
        selected={selected}
        onSelect={() => {}}
        disabled={undefined}
        today={NOW}
        defaultMonth={selected}
        span={span}
      />
    </I18nProvider>,
  );
}

function selectNamed(html: string, label: string): string {
  const match = new RegExp(
    `<select[^>]*aria-label="${label}"[^>]*>([\\s\\S]*?)</select>`,
  ).exec(html);
  expect(match, `select "${label}"`).not.toBeNull();
  return match![0];
}

function optionValues(select: string): number[] {
  return [...select.matchAll(/<option[^>]*value="(\d+)"/g)].map((m) =>
    Number(m[1]),
  );
}

describe("calendarSpan", () => {
  it("reaches 120 years back to this month for a date of birth", () => {
    const { startMonth, endMonth } = calendarSpan("past-long", {}, NOW);
    expect(startMonth).toEqual(new Date(1906, 0, 1));
    expect(endMonth).toEqual(new Date(2026, 11, 1));
  });

  it("reaches 30 years back for an ordinary past date", () => {
    const { startMonth, endMonth } = calendarSpan("past", {}, NOW);
    expect(startMonth).toEqual(new Date(1996, 0, 1));
    expect(endMonth).toEqual(new Date(2026, 11, 1));
  });

  it("reaches 10 years ahead for a date that may still be coming", () => {
    const { endMonth } = calendarSpan("span", {}, NOW);
    expect(endMonth).toEqual(new Date(2036, 11, 1));
  });

  it("narrows to min and max", () => {
    const { startMonth, endMonth } = calendarSpan(
      "span",
      { minDate: new Date(2020, 4, 17), maxDate: new Date(2027, 1, 3) },
      NOW,
    );
    expect(startMonth).toEqual(new Date(2020, 4, 1));
    expect(endMonth).toEqual(new Date(2027, 1, 1));
  });

  it("widens to a stored date outside the reach", () => {
    const { startMonth } = calendarSpan(
      "past",
      { selectedDate: new Date(1980, 6, 9) },
      NOW,
    );
    expect(startMonth).toEqual(new Date(1980, 6, 1));
  });
});

describe("<DateFieldCalendar> year jump", () => {
  it("offers every year from 120 back to now on a date of birth", () => {
    const html = renderCalendar(
      calendarSpan("past-long", {}, NOW),
      new Date(1996, 2, 15),
    );
    const years = selectNamed(html, "Choose year");
    expect(years).toContain('data-slot="native-select"');
    const values = optionValues(years);
    expect(Math.min(...values)).toBe(1906);
    expect(Math.max(...values)).toBe(2026);
    expect(values).toHaveLength(121);
    expect(years).toMatch(/<option[^>]*value="1996"[^>]*selected=""/);

    const months = selectNamed(html, "Choose month");
    expect(optionValues(months)).toHaveLength(12);
    expect(months).toContain(">Mar<");
  });

  it("names the months and the selects in the interface language", () => {
    const html = renderCalendar(
      calendarSpan("past-long", {}, NOW),
      new Date(1996, 2, 15),
      "de",
    );
    expect(selectNamed(html, "Monat wählen")).toContain(">Mär<");
    selectNamed(html, "Jahr wählen");
  });

  it("keeps the plain month caption on a field without a range", () => {
    const html = renderCalendar(undefined, new Date(2026, 10, 30));
    expect(html).not.toContain("<select");
  });
});
