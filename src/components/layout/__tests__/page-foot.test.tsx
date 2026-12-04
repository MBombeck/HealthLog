/**
 * The foot of a page has one shape: a hairline 40 px under the last card and
 * one quiet line of links, each ending in the glyph that says where it goes.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { PageFoot } from "../page-foot";

describe("<PageFoot>", () => {
  it("renders nothing without a link or a meta line", () => {
    expect(renderToStaticMarkup(<PageFoot />)).toBe("");
  });

  it("draws the line and keeps its own distance to the content", () => {
    const html = renderToStaticMarkup(
      <PageFoot
        links={[{ href: "/care/practitioners", label: "Address book" }]}
      />,
    );
    // `mt-10` collapses with the column's own `space-y-*` margin, so the
    // distance does not depend on the page the foot stands on.
    expect(html).toMatch(/data-slot="page-foot"[^>]*class="[^"]*\bmt-10\b/);
    expect(html).toMatch(/data-slot="page-foot"[^>]*class="[^"]*\bborder-t\b/);
  });

  it("ends an app link in a chevron and a documentation link in an arrow", () => {
    const html = renderToStaticMarkup(
      <PageFoot
        links={[
          { href: "/documents", label: "Report documents", slot: "in-app" },
          {
            href: "https://docs.healthlog.dev/guides/shared-access/",
            label: "How sharing works",
            slot: "docs",
          },
        ]}
      />,
    );
    const inApp = html.slice(html.indexOf('data-slot="in-app"'));
    const docs = html.slice(html.indexOf('data-slot="docs"'));
    expect(inApp.slice(0, inApp.indexOf("</a>"))).toContain(
      "lucide-chevron-right",
    );
    expect(docs.slice(0, docs.indexOf("</a>"))).toContain(
      "lucide-arrow-up-right",
    );
  });
});
