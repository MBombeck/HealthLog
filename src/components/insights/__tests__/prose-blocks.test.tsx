import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import { ProseBlocks } from "@/components/insights/prose-blocks";
import { splitParagraphs } from "@/components/insights/prose-runs";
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
    expect(html).toContain('tabindex="0"');
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("focus-visible:ring-input-focus");
    expect(html).toContain("outline-none");
    expect(html).toContain("focus-visible:ring-2");
    expect(html).toContain('<table class="w-full text-sm">');
    expect(html).not.toContain('data-slot="table-container"');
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

  it("matches result table spacing, alignment, and accessible scrolling", () => {
    const text =
      "| Left | Center | Right | Default |\n| :--- | :---: | ---: | --- |\n| a | b | 10 | d |";
    const html = render(<StreamedProse content={text} streaming={false} />);

    const wrapper = html.match(
      /<div role="region" aria-label="Table" tabindex="0" class="([^"]*overflow-x-auto[^"]*)"><table class="w-full text-sm">/,
    );
    expect(wrapper).not.toBeNull();
    const wrapperClasses = wrapper?.[1].split(/\s+/) ?? [];
    for (const required of [
      "focus-visible:ring-input-focus",
      "relative",
      "overflow-x-auto",
      "rounded-md",
      "outline-none",
      "focus-visible:ring-2",
    ]) {
      expect(wrapperClasses).toContain(required);
    }
    expect(html).not.toContain('data-slot="table-container"');
    // A single scroll container: the native table replaces the Table
    // primitive's wrapper instead of adding a second one.
    expect((html.match(/overflow-x-auto/g) ?? []).length).toBe(1);

    const headers = [...html.matchAll(/<th\b[^>]*class="([^"]*)"/g)].map(
      (match) => match[1].split(/\s+/),
    );
    expect(headers).toHaveLength(4);
    for (const classes of headers) {
      expect(classes).toContain("h-9");
      expect(classes).toContain("px-3");
    }
    expect(headers[0]).toContain("text-left");
    expect(headers[1]).toContain("text-center");
    expect(headers[1]).not.toContain("text-left");
    expect(headers[2]).toContain("text-right");
    expect(headers[2]).not.toContain("text-left");
    expect(headers[2]).toContain("tabular-nums");
    expect(headers[3]).toContain("text-left");
    expect(headers[0]).not.toContain("tabular-nums");
    expect(headers[1]).not.toContain("tabular-nums");
    expect(headers[3]).not.toContain("tabular-nums");

    // The header row does not light up under the pointer.
    expect(html).toMatch(
      /<thead[^>]*><tr[^>]*class="border-b hover:bg-transparent"/,
    );

    const cells = [...html.matchAll(/<td\b[^>]*class="([^"]*)"/g)].map(
      (match) => match[1].split(/\s+/),
    );
    expect(cells).toHaveLength(4);
    for (const classes of cells) {
      expect(classes).toContain("px-3");
      expect(classes).toContain("py-1.5");
    }
    expect(cells[0]).toContain("text-left");
    expect(cells[1]).toContain("text-center");
    expect(cells[1]).not.toContain("text-left");
    expect(cells[2]).toContain("text-right");
    expect(cells[2]).not.toContain("text-left");
    expect(cells[2]).toContain("tabular-nums");
    expect(cells[2]).toContain("whitespace-nowrap");
    expect(cells[0]).toContain("whitespace-normal");
    expect(cells[3]).toContain("text-left");
    expect(cells[0]).not.toContain("tabular-nums");
    expect(cells[1]).not.toContain("tabular-nums");
    expect(cells[3]).not.toContain("tabular-nums");
  });

  it("only recognizes valid table headers and preserves malformed lines", () => {
    for (const text of ["a | b", "a | b\n--- | :", "a | b\n--- | --- | ---"]) {
      const html = render(<StreamedProse content={text} streaming={false} />);
      expect(html).not.toContain("<table");
      expect(html).toContain("<p");
    }
  });

  it("reads a separator of one or two dashes", () => {
    for (const separator of ["|--|--|", "|:-:|-:|", "- | -"]) {
      const html = render(
        <StreamedProse
          content={`| A | B |\n${separator}\n| 1 | 2 |`}
          streaming={false}
        />,
      );
      expect(html).toContain("<table");
      expect(html).toContain(">2</td>");
    }
  });

  it("keeps a row with too many cells, and the rows after it, in the table", () => {
    const html = render(
      <StreamedProse
        content={"| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 |"}
        streaming={false}
      />,
    );
    expect(
      [...html.matchAll(/<td\b[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]),
    ).toEqual(["1", "2, 3", "4", "5"]);
    expect(html).not.toContain("<p");
  });

  it("wraps a sentence in a right-aligned column, and keeps a number on one line", () => {
    const sentence = "Shorter than usual because of the late flight home";
    const html = render(
      <StreamedProse
        content={`| A | B |\n| --- | ---: |\n| 1 | 7.5 h |\n| 2 | ${sentence} |`}
        streaming={false}
      />,
    );
    const classOf = (cell: string) =>
      new RegExp(`<td[^>]*class="([^"]*)"[^>]*>${cell}<`).exec(html)?.[1];
    expect(classOf("7.5 h")).toContain("whitespace-nowrap");
    expect(classOf(sentence)).toContain("text-right");
    expect(classOf(sentence)).toContain("whitespace-normal");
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
        /<div role="region" aria-label="Table" tabindex="0" class="[^"]*\[&amp;:not\(:first-child\)\]:mt-2[^"]*overflow-x-auto[^"]*"><table class="w-full text-sm">/,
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
    const incomplete = "| A | B |\n| --- |\n| trailing\\";
    expect(
      render(<StreamedProse content={incomplete} streaming={false} />),
    ).not.toContain("<table");
    expect(
      render(<StreamedProse content={incomplete} streaming />),
    ).not.toContain("<table");
  });

  it("hides an incomplete streamed row until the line completes", () => {
    const header = "| A | B |\n| --- | --- |";
    expect(render(<StreamedProse content={header} streaming />)).not.toContain(
      "<table",
    );
    const partial = render(
      <StreamedProse content={`${header}\n| one | tw`} streaming />,
    );
    expect(partial).toContain("<table");
    expect(partial).not.toContain("<td");
    expect(partial).not.toContain("one | tw");
    expect(partial).not.toContain("tw");

    const complete = render(
      <StreamedProse content={`${header}\n| one | two |\n`} streaming />,
    );
    expect(complete).toContain("<td");
    expect(complete).toContain(">one</td>");
    expect(complete).toContain(">two</td>");

    const nextPartial = render(
      <StreamedProse content={`${header}\n| one | two |\n| thr`} streaming />,
    );
    expect(nextPartial).toContain("<td");
    expect(nextPartial).toContain(">one</td>");
    expect(nextPartial).not.toContain("thr");

    const nextComplete = render(
      <StreamedProse
        content={`${header}\n| one | two |\n| three | 3 |\n`}
        streaming
      />,
    );
    expect((nextComplete.match(/<td\b/g) ?? []).length).toBe(4);
    expect(nextComplete).toContain(">three</td>");
    expect(nextComplete).toContain(">3</td>");

    expect(
      render(
        <StreamedProse
          content={`${header}\n| one | two |`}
          streaming={false}
        />,
      ),
    ).toContain(">one</td>");
  });

  it("keeps ordinary text after a streamed table visible", () => {
    const table = "| A | B |\n| --- | --- |\n| one | two |";
    const after = render(
      <StreamedProse content={`${table}\nAfter`} streaming />,
    );
    expect(after).toContain("<table");
    expect(after).toContain(">one</td>");
    expect(after).toContain(">After</p>");

    const withPipe = render(
      <StreamedProse content={`${table}\nAfter | note`} streaming />,
    );
    expect(withPipe).toContain(">one</td>");
    expect(withPipe).toContain(">After | note</p>");
    expect((withPipe.match(/<td\b/g) ?? []).length).toBe(2);

    const separate = render(
      <StreamedProse content={`${table}\n\nAfter | note`} streaming />,
    );
    expect(separate).toContain("<table");
    expect(separate).toContain(">one</td>");
    expect(separate).toContain(">After </span>");
    expect(separate).toContain(">note</span>");
  });

  it("keeps unprefixed table-height lines visible while they grow", () => {
    const header = "| A | B |\n| --- | --- |";

    const word = render(
      <StreamedProse content={`${header}\nBeta`} streaming />,
    );
    expect(word).toContain("<table");
    expect(word).toContain(">Beta</p>");

    const rowFragment = render(
      <StreamedProse content={`${header}\nBeta | 2`} streaming />,
    );
    expect(rowFragment).toContain("<table");
    expect(rowFragment).not.toContain("<td");
    expect(rowFragment).toContain(">Beta | 2</p>");

    const completed = render(
      <StreamedProse content={`${header}\nBeta | 2\n`} streaming />,
    );
    expect((completed.match(/<td\b/g) ?? []).length).toBe(2);
    expect(completed).toContain(">Beta</td>");
    expect(completed).toContain(">2</td>");
    expect(completed).not.toContain("Beta | 2");
    expect((completed.match(/>Beta<\/td>/g) ?? []).length).toBe(1);

    const settled = render(
      <StreamedProse content={`${header}\nBeta | 2`} streaming={false} />,
    );
    expect((settled.match(/<td\b/g) ?? []).length).toBe(2);
    expect(settled).toContain(">Beta</td>");
    expect(settled).toContain(">2</td>");
    expect((settled.match(/>Beta<\/td>/g) ?? []).length).toBe(1);
  });

  it("hides prefixed trailing rows until the line is complete", () => {
    const table = "| A | B |\n| --- | --- |\n| one | two |";
    const partials = ["|", "| Beta", "  | Beta | 2", "| Beta | 2 |"];

    for (const partial of partials) {
      const hidden = render(
        <StreamedProse content={`${table}\n${partial}`} streaming />,
      );
      expect((hidden.match(/<td\b/g) ?? []).length).toBe(2);
      expect((hidden.match(/<tr\b/g) ?? []).length).toBe(2);
      expect(hidden).toContain(">one</td>");
      if (partial.includes("Beta")) {
        expect(hidden).not.toContain("Beta");
      } else {
        expect(hidden).not.toContain(">|</p>");
      }

      const completedStream = render(
        <StreamedProse content={`${table}\n${partial}\n`} streaming />,
      );
      expect((completedStream.match(/<td\b/g) ?? []).length).toBe(4);
      expect((completedStream.match(/<tr\b/g) ?? []).length).toBe(3);

      const settled = render(
        <StreamedProse content={`${table}\n${partial}`} streaming={false} />,
      );
      expect((settled.match(/<td\b/g) ?? []).length).toBe(4);
      expect((settled.match(/<tr\b/g) ?? []).length).toBe(3);

      if (partial.includes("Beta")) {
        expect((completedStream.match(/>Beta<\/td>/g) ?? []).length).toBe(1);
        expect((settled.match(/>Beta<\/td>/g) ?? []).length).toBe(1);
      }
      if (partial.includes("2")) {
        expect((completedStream.match(/>2<\/td>/g) ?? []).length).toBe(1);
        expect((settled.match(/>2<\/td>/g) ?? []).length).toBe(1);
      }
    }
  });

  it("holds back a growing row with too many cells, and shows escaped pipes", () => {
    const table = "| A | B |\n| --- | --- |\n| one | two |";
    const oversized = render(
      <StreamedProse content={`${table}\n| Beta | 2 | extra`} streaming />,
    );
    expect(oversized).toContain("<table");
    expect(oversized).toContain(">one</td>");
    expect(oversized).not.toContain("Beta");
    expect((oversized.match(/<td\b/g) ?? []).length).toBe(2);

    const escaped = render(
      <StreamedProse content={`${table}\nThe ratio is x \\| y`} streaming />,
    );
    expect(escaped).toContain("<table");
    expect(escaped).toContain(">The ratio is x \\| y</p>");
  });

  it("keeps multiple streamed tables and hides only the growing row", () => {
    const first = "| A | B |\n| --- | --- |\n| one | two |";
    const second = "| C | D |\n| --- | --- |\n| three | four |\n| fi";
    const partial = render(
      <StreamedProse content={`${first}\n\n${second}`} streaming />,
    );
    expect((partial.match(/<table\b/g) ?? []).length).toBe(2);
    expect(partial).toContain(">one</td>");
    expect(partial).toContain(">three</td>");
    expect(partial).not.toContain(">fi");

    const complete = render(
      <StreamedProse content={`${first}\n\n${second}ve |\n`} streaming />,
    );
    expect((complete.match(/<table\b/g) ?? []).length).toBe(2);
    expect(complete).toContain(">five</td>");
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
