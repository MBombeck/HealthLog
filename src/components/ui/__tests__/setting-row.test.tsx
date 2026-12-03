import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Bell } from "lucide-react";

import { SettingLinkRow } from "../setting-link-row";
import { SettingRow, SettingRows } from "../setting-row";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(node);
}

function classOf(html: string, slot: string): string[] {
  const m = new RegExp(`data-slot="${slot}"[^>]*class="([^"]*)"`).exec(html);
  expect(m, `no ${slot} in the markup`).not.toBeNull();
  return m![1]!.replaceAll("&amp;", "&").split(" ");
}

describe("<SettingRow>", () => {
  it("has one height, with or without a meta line", () => {
    const single = render(<SettingRow label="Mood reminder" />);
    const meta = render(
      <SettingRow label="Show values" meta="They appear on the lock screen." />,
    );
    for (const html of [single, meta]) {
      expect(classOf(html, "setting-row")).toEqual(
        expect.arrayContaining(["min-h-14", "py-2", "items-center"]),
      );
    }
    expect(single).toContain('data-row-type="single"');
    expect(meta).toContain('data-row-type="meta"');
  });

  it("carries no side padding of its own", () => {
    const row = classOf(render(<SettingRow label="Visits" />), "setting-row");
    expect(row.filter((c) => /^(?:[a-z]+:)?p[xlrse]?-/.test(c))).toEqual([]);
  });

  it("renders the name over one muted meta line", () => {
    const html = render(
      <SettingRow label="Show values" meta="They appear on the lock screen." />,
    );
    expect(html).toContain('<p class="text-sm font-medium">Show values</p>');
    expect(html).toContain(
      '<p data-slot="setting-row-meta" class="text-muted-foreground text-xs">They appear on the lock screen.</p>',
    );
    expect(html.indexOf("Show values")).toBeLessThan(
      html.indexOf("They appear"),
    );
  });

  it("puts the one trailing element after the text", () => {
    const html = render(
      <SettingRow label="Frequency" icon={Bell} trailing={<b>Weekly</b>} />,
    );
    expect(html.indexOf("Frequency")).toBeLessThan(html.indexOf("Weekly"));
    expect(html).toContain("<svg");
    expect(render(<SettingRow label="Frequency" />)).not.toContain(
      "setting-row-trailing",
    );
  });

  it("lets a long value give way to the name, never the name to the value", () => {
    // At 390 px a value of 26 characters took the whole row and the name
    // ran under it. The name's side keeps a floor; the value's side may
    // shrink, and a `RowValue` cuts its own text short.
    const html = render(
      <SettingRow label="Frequency" trailing={<b>At most once a week</b>} />,
    );
    expect(html).toMatch(/<div class="[^"]*\bmin-w-\[40%\][^"]*\bflex-1\b/);
    const trailing = classOf(html, "setting-row-trailing");
    expect(trailing).toContain("min-w-0");
    expect(trailing).not.toContain("shrink-0");
  });

  it("binds the name to its control when it is given the control's id", () => {
    const html = render(
      <SettingRow label="Frequency" labelFor="freq" meta="x" metaId="freq-d" />,
    );
    expect(html).toMatch(/<label[^>]*for="freq"/);
    expect(html).toContain('<p id="freq-d"');
  });
});

describe("<SettingLinkRow>", () => {
  it("is one link over the whole row, with a chevron and no button", () => {
    const html = render(
      <SettingLinkRow
        href="/settings/notifications"
        label="Medication doses"
        value="Per medication"
      />,
    );
    expect(html).toMatch(
      /<a[^>]*data-slot="setting-row-action"[^>]*href="\/settings\/notifications"|<a[^>]*href="\/settings\/notifications"[^>]*data-slot="setting-row-action"/,
    );
    expect(html).toMatch(/<a[^>]*class="[^"]*after:absolute after:inset-0/);
    expect(classOf(html, "setting-link-row")).toEqual(
      expect.arrayContaining(["relative", "min-h-14"]),
    );
    expect(html).toContain("Per medication");
    expect(html).toContain('data-slot="row-value"');
    expect(html).toContain("<svg");
    expect(html).not.toContain("<button");
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it("keeps the marker the container finds its rows by", () => {
    expect(render(<SettingLinkRow href="/x" label="X" />)).toContain(
      'data-setting-row=""',
    );
  });
});

describe("<SettingRows>", () => {
  const html = render(
    <SettingRows>
      <SettingRow label="A" />
      <SettingRow label="B" />
    </SettingRows>,
  );
  const cls = classOf(html, "setting-rows");

  it("separates its rows with a hairline and adds no gap", () => {
    expect(cls).toEqual(
      expect.arrayContaining(["divide-y", "divide-border/70"]),
    );
    expect(cls.filter((c) => /(?:^|:)(?:gap|space-[xy])-/.test(c))).toEqual([]);
  });

  it("reaches the card edge and hands the card's inset to its rows", () => {
    expect(cls).toEqual(
      expect.arrayContaining([
        "-mx-4",
        "md:-mx-6",
        "[&_[data-setting-row]]:px-4",
        "md:[&_[data-setting-row]]:px-6",
      ]),
    );
  });

  it("stays inside a card without padding, and inside a sheet", () => {
    expect(cls).toEqual(
      expect.arrayContaining([
        "[[data-flush]_&]:mx-0",
        "[[data-surface=sheet]_&]:mx-0",
        "[[data-surface=sheet]_&_[data-setting-row]]:px-0",
      ]),
    );
  });
});
