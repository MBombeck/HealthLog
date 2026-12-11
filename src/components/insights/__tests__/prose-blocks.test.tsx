import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import {
  ProseBlocks,
  splitParagraphs,
} from "@/components/insights/prose-blocks";
import {
  StreamedProse,
  splitProseSegments,
} from "@/components/insights/coach-panel/streamed-prose";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

describe("splitParagraphs", () => {
  it("splits on blank lines and trims, dropping empties", () => {
    expect(splitParagraphs("one\n\ntwo")).toEqual(["one", "two"]);
    expect(splitParagraphs("  a  \n\n\n  b  ")).toEqual(["a", "b"]);
    expect(splitParagraphs("solo")).toEqual(["solo"]);
    expect(splitParagraphs("\n\n  \n\n")).toEqual([]);
  });

  it("keeps a single newline inside one paragraph", () => {
    expect(splitParagraphs("line1\nline2")).toEqual(["line1\nline2"]);
  });
});

describe("ProseBlocks", () => {
  it("renders blank-line-separated text as real <p> blocks", () => {
    const html = render(<ProseBlocks text={"First idea.\n\nSecond idea."} />);
    const paras = (html.match(/<p\b/g) ?? []).length;
    expect(paras).toBe(2);
    expect(html).toContain("First idea.");
    expect(html).toContain("Second idea.");
  });

  it("turns a single newline into a <br/>", () => {
    const html = render(<ProseBlocks text={"line a\nline b"} />);
    expect(html).toContain("<br/>");
    expect((html.match(/<p\b/g) ?? []).length).toBe(1);
  });

  it("strips stray chart tokens from the prose by default", () => {
    const html = render(
      <ProseBlocks text={"Your weight metric:WEIGHT held."} />,
    );
    expect(html).not.toContain("metric:WEIGHT");
    expect(html).toContain("Your weight");
  });

  it("linkifies a catalog-known /learn/<slug> reference as a safe anchor", () => {
    const html = render(
      <ProseBlocks
        text={"More on this: https://healthlog.dev/learn/resting-heart-rate"}
      />,
    );
    expect(html).toContain('data-slot="inline-learn-link"');
    expect(html).toContain("/learn/resting-heart-rate");
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("leaves an unknown /learn slug as plain text (fail-closed)", () => {
    const html = render(
      <ProseBlocks text={"see https://healthlog.dev/learn/totally-made-up"} />,
    );
    expect(html).not.toContain('data-slot="inline-learn-link"');
    expect(html).toContain("/learn/totally-made-up");
  });

  it("does not strip or linkify when both are disabled (user text)", () => {
    const html = render(
      <ProseBlocks
        text={"keep metric:WEIGHT and /learn/resting-heart-rate verbatim"}
        strip={false}
        linkify={false}
      />,
    );
    expect(html).toContain("metric:WEIGHT");
    expect(html).not.toContain('data-slot="inline-learn-link"');
  });

  it("groups consecutive '- ' lines into a real <ul> and strips the markers", () => {
    const html = render(
      <ProseBlocks
        text={
          "Two options stand out:\n- walk after lunch\n- an earlier bedtime\n\nBoth are low effort."
        }
      />,
    );
    expect((html.match(/<ul\b/g) ?? []).length).toBe(1);
    expect((html.match(/<li\b/g) ?? []).length).toBe(2);
    expect(html).toContain("walk after lunch");
    expect(html).not.toContain("- walk");
    // The intro line and the trailing paragraph stay real <p> blocks.
    expect((html.match(/<p\b/g) ?? []).length).toBe(2);
  });

  it("renders a **bold** span as <strong> and leaves unclosed markers literal", () => {
    const html = render(
      <ProseBlocks
        text={"The **key takeaway** stands.\n\nA stray ** stays literal."}
      />,
    );
    expect(html).toContain("<strong>key takeaway</strong>");
    expect(html).toContain("A stray ** stays literal.");
  });
});

describe("StreamedProse", () => {
  it("renders complete Coach tables with alignment and inline formatting", () => {
    const text =
      "Intro\n| Left | Middle | Right |\n| :--- | :---: | ---: |\n| **Strong** | /learn/resting-heart-rate | metric:WEIGHT value |\nAfter";
    const html = render(<StreamedProse content={text} streaming={false} />);
    expect(html).toContain(
      '<div data-slot="table-container" class="relative w-full overflow-x-auto">',
    );
    for (const tag of ["table", "thead", "tbody", "th", "td"])
      expect(html).toMatch(new RegExp(`<${tag}\\b`));
    for (const alignment of ["text-left", "text-center", "text-right"])
      expect(html).toContain(alignment);
    expect(html).toContain("<strong>Strong</strong>");
    expect(html).toContain('data-slot="inline-learn-link"');
    expect(html).not.toContain("metric:WEIGHT");
    expect(html).toContain("Intro</p>");
    expect(html).toContain("After</p>");
  });

  it("only recognizes valid table headers and preserves malformed lines", () => {
    for (const text of ["a | b", "a | b\n--- | --", "a | b\n--- | --- | ---"]) {
      const html = render(<StreamedProse content={text} streaming={false} />);
      expect(html).not.toContain("<table");
      expect(html).toContain("<p");
    }
    const html = render(
      <StreamedProse
        content={"a | b\n--- | ---\none | two | three"}
        streaming={false}
      />,
    );
    expect(html).toContain("one | two | three");
  });

  it("handles escaped pipes, lists, and opt-in settings", () => {
    const text =
      "- item\n| Column | Other |\n| --- | --- |\n| a \\| b | metric:WEIGHT /learn/resting-heart-rate |";
    const html = render(
      <ProseBlocks text={text} strip={false} linkify={false} tables />,
    );
    expect(html).toContain("<ul");
    expect(html).toContain("a | b");
    expect(html).toContain("metric:WEIGHT");
    expect(html).not.toContain('data-slot="inline-learn-link"');
    expect(render(<ProseBlocks text={text} />)).not.toContain("<table");
  });

  it("decodes escaped backslashes and preserves pipe delimiter parity", () => {
    const text = String.raw`| A | B |
| --- | --- |
| path \\ name | a \| b |
| end\\| next |`;
    const html = render(<ProseBlocks text={text} tables />);
    expect(html).toContain(String.raw`path \ name`);
    expect(html).toContain("a | b");
    expect(html).toContain(String.raw`end\</td>`);
    expect(html).toContain(">next</td>");
  });

  it("adds block spacing to tables following paragraphs and lists", () => {
    for (const prefix of ["Intro", "- item"]) {
      const html = render(
        <ProseBlocks text={`${prefix}\n| A | B |\n| --- | --- |`} tables />,
      );
      expect(html).toMatch(
        /<div class="[^"]*\[&amp;:not\(:first-child\)\]:mt-2[^"]*"><div data-slot="table-container"/,
      );
    }
  });

  it("pads short rows and keeps subsequent table rows", () => {
    const text =
      "| A | B | C |\n| --- | --- | --- |\n| one | two |\n| three | four | five |";
    const html = render(<StreamedProse content={text} streaming={false} />);
    expect((html.match(/<td\b/g) ?? []).length).toBe(6);
    expect(html).toContain(">five</td>");
    const streamed = render(<StreamedProse content={`${text}\n`} streaming />);
    expect((streamed.match(/<td\b/g) ?? []).length).toBe(6);
  });

  it("bounds columns, rows, and the total number of cells", () => {
    const table = (columns: number, rows: number) => {
      const header = `|${"heading|".repeat(columns)}`;
      const separator = `|${"---|".repeat(columns)}`;
      return `${header}\n${separator}\n${"|value|\n".repeat(rows)}end`;
    };

    // The total includes the header: 20 columns across 50 rows is 1000 cells.
    const atCellLimit = render(
      <StreamedProse content={table(20, 49)} streaming={false} />,
    );
    expect((atCellLimit.match(/data-slot="table-cell"/g) ?? []).length).toBe(
      980,
    );
    const overCellLimit = render(
      <StreamedProse content={table(20, 50)} streaming={false} />,
    );
    expect(overCellLimit).not.toContain("<table");
    expect(overCellLimit).toContain("|value|");
    expect(overCellLimit).toContain("end");
    expect(
      render(<StreamedProse content={`${table(20, 50)}\n`} streaming />),
    ).not.toContain("<table");

    expect(
      render(<StreamedProse content={table(1, 100)} streaming={false} />),
    ).toContain("<table");
    const overRows = table(1, 101);
    expect(
      render(<StreamedProse content={overRows} streaming={false} />),
    ).not.toContain("<table");
    expect(
      render(<StreamedProse content={overRows + "\n"} streaming />),
    ).not.toContain("<table");

    const overColumns = table(21, 1);
    expect(
      render(<StreamedProse content={overColumns} streaming={false} />),
    ).not.toContain("<table");
    expect(
      render(<StreamedProse content={overColumns + "\n"} streaming />),
    ).not.toContain("<table");
  });

  it("keeps a wide table with short rows as text without expanding cells", () => {
    const text = `|${"a|".repeat(200)}\n|${"---|".repeat(200)}\n${"|\n".repeat(200)}end`;
    const html = render(<StreamedProse content={text} streaming={false} />);
    expect(html).not.toContain("<table");
    expect(html).not.toContain('data-slot="table-cell"');
    expect(html).toContain("end");
    expect(html.length).toBeLessThan(5000);
  });

  it("leaves HTML and arbitrary links as text in table cells", () => {
    const text =
      '| A | B |\n| --- | --- |\n| <img src=x onerror=alert(1)> | <a href="javascript:alert(1)">click</a> |';
    for (const streaming of [false, true]) {
      const html = render(
        <StreamedProse content={`${text}\n`} streaming={streaming} />,
      );
      expect(html).toContain("&lt;img");
      expect(html).toContain("&lt;a href=");
      expect(html).not.toContain("<img");
      expect(html).not.toContain("<a href=");
    }
  });

  it("keeps catalog links closed to known guides in table cells", () => {
    const text =
      "| A | B |\n| --- | --- |\n| /learn/resting-heart-rate | https://example.invalid/path |\n";
    const html = render(<StreamedProse content={text} streaming={false} />);
    expect(html).toContain('data-slot="inline-learn-link"');
    expect(html).not.toContain('href="https://example.invalid/path"');
    expect(render(<StreamedProse content={text} streaming />)).not.toContain(
      'data-slot="inline-learn-link"',
    );
  });

  it("handles longer escaped pipe sequences and incomplete tables", () => {
    const text = String.raw`| A | B |
| --- | --- |
| three\\\|pipes | four\\\\|`;
    const html = render(<StreamedProse content={text} streaming={false} />);
    expect(html).toContain(String.raw`three\|pipes`);
    expect(html).toContain(String.raw`four\\`);
    const incomplete = "| A | B |\n| --- | --\n| trailing\\";
    expect(
      render(<StreamedProse content={incomplete} streaming={false} />),
    ).not.toContain("<table");
    expect(
      render(<StreamedProse content={incomplete} streaming />),
    ).not.toContain("<table");
  });

  it("waits for complete streamed table lines and finishes the last row", () => {
    const header = "| A | B |\n| --- | --- |";
    expect(render(<StreamedProse content={header} streaming />)).not.toContain(
      "<table",
    );
    const partial = render(
      <StreamedProse content={`${header}\n| one | tw`} streaming />,
    );
    expect(partial).toContain("<table");
    expect(partial).not.toContain("<td");
    expect(partial).toContain("one | tw");
    const complete = render(
      <StreamedProse content={`${header}\n| one | two |\n`} streaming />,
    );
    expect(complete).toContain("<td");
    expect(
      render(
        <StreamedProse
          content={`${header}\n| one | two |`}
          streaming={false}
        />,
      ),
    ).toContain("<td");
  });
  it("settles to real paragraph blocks when not streaming", () => {
    const html = render(
      <StreamedProse
        content={"Where things stand.\n\nOne thing to try."}
        streaming={false}
      />,
    );
    expect((html.match(/<p\b/g) ?? []).length).toBe(2);
    expect(html).toContain("Where things stand.");
    expect(html).toContain("One thing to try.");
  });

  it("animates only the growing tail paragraph while streaming", () => {
    const html = render(
      <StreamedProse
        content={"Settled paragraph.\n\nGrowing tail words"}
        streaming
      />,
    );
    // The completed first paragraph settles as plain text (no spans).
    expect(html).toContain("Settled paragraph.");
    // The tail renders each word in its own fade-in span.
    for (const word of ["Growing ", "tail ", "words"]) {
      expect(html).toContain(`>${word}</span>`);
    }
  });

  it("does not leak a chart token into streamed prose", () => {
    const html = render(
      <StreamedProse content={"Trending up metric:WEIGHT"} streaming />,
    );
    expect(html).not.toContain("metric:WEIGHT");
  });
});

describe("splitProseSegments", () => {
  it("keeps each word with its trailing whitespace", () => {
    expect(splitProseSegments("a b c")).toEqual(["a ", "b ", "c"]);
    expect(splitProseSegments("")).toEqual([]);
  });
});
