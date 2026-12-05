/**
 * The brand mark is ink (1.50) and has one geometry. The rendered `Logo`,
 * the favicon, the web app manifest and the README marks carry no purple
 * (the two hex values are the dark and light purple the mark had before).
 * Every static copy is generated from `src/components/ui/logo-mark.json`
 * by the icon generator in `scripts/brand`; a copy edited by hand, or a
 * favicon.ico left in `src/app` (Next links it ahead of the SVG), would
 * show a different heart on one surface than on the others.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { describe, expect, it } from "vitest";

import MARK from "@/components/ui/logo-mark.json";
import { readSource } from "./helpers/source-files";
import { Logo } from "@/components/ui/logo";

const ROOT = join(__dirname, "..", "..");
const ASSETS = [
  "public/favicon.svg",
  "public/manifest.json",
  "public/logo-readme.svg",
  "public/logo-readme-dark.svg",
];
const MARK_SVGS = [
  "public/favicon.svg",
  "public/logo-readme.svg",
  "public/logo-readme-dark.svg",
];
const PURPLE = /#(?:bd93f9|644ac9)\b/i;

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): [number, number] {
  const buf = readFileSync(join(ROOT, file));
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

describe("brand mark is monochrome", () => {
  it("the Logo draws heart and pulse line in currentColor, ink by default", () => {
    const html = renderToStaticMarkup(createElement(Logo));
    expect(html).not.toMatch(PURPLE);
    expect(html).not.toMatch(/var\(--brand\)/);
    expect(html).toMatch(/class="text-primary shrink-0"/);
    expect(html).toMatch(/stroke="currentColor"/);
  });

  it.each(ASSETS)("%s holds no purple hex", (file) => {
    const text = readSource(file, file.endsWith(".json") ? '"icons"' : "<svg");
    expect(text).not.toMatch(PURPLE);
  });

  it("the favicon switches its ink with the colour scheme", () => {
    const text = readSource("public/favicon.svg", "<svg");
    expect(text).toMatch(/#42403C/i);
    expect(text).toMatch(/@media \(prefers-color-scheme: dark\)[^}]*#EBEBF5/i);
  });
});

describe("brand mark has one geometry", () => {
  it("the Logo draws the mark from logo-mark.json, unclipped, with no id", () => {
    const html = renderToStaticMarkup(createElement(Logo));
    expect(html).toContain(`d="${MARK.heart}"`);
    // Outline and pulse are one stroked path, so they join in one stroke.
    expect(html).toContain(`d="${MARK.heart} ${MARK.pulse}"`);
    expect(html).toContain(`stroke-width="${MARK.stroke}"`);
    // A clip path needs an id, and two Logos on one page (rail and top bar)
    // would share it; the pulse line ends on the outline instead.
    expect(html).not.toMatch(/clip/i);
    expect(html).not.toMatch(/\sid="/);
  });

  it("the pulse line runs from edge to edge on one level", () => {
    // Starts and ends at the same height, on mirrored points of the outline.
    const start = MARK.pulse.match(/^M([\d.]+) ([\d.]+)H/);
    const end = MARK.pulse.match(/h([\d.]+)$/);
    expect(start).not.toBeNull();
    expect(end).not.toBeNull();
    const [, x0] = start!.map(Number);
    const steps = MARK.pulse
      .slice(MARK.pulse.indexOf("l") + 1, MARK.pulse.lastIndexOf("h"))
      .match(/-?\d*\.?\d+/g)!
      .map(Number);
    const firstH = Number(MARK.pulse.match(/H([\d.]+)/)![1]);
    let x = firstH;
    let dy = 0;
    for (let i = 0; i < steps.length; i += 2) {
      x += steps[i];
      dy += steps[i + 1];
    }
    x += Number(end![1]);
    expect(dy).toBe(0);
    expect(x0 + x).toBeCloseTo(24, 6);
  });

  it.each(MARK_SVGS)("%s carries the generated mark", (file) => {
    const text = readSource(file, "<svg");
    expect(text).toContain(`d="${MARK.heart}"`);
    expect(text).toContain(`d="${MARK.heart} ${MARK.pulse}"`);
    expect(text).toContain(`stroke-width="${MARK.stroke}"`);
    expect(text).not.toMatch(/clip/i);
  });

  it("the favicon.ico is the generated one in public, not a raster in src/app", () => {
    expect(existsSync(join(ROOT, "src/app/favicon.ico"))).toBe(false);
    const ico = readFileSync(join(ROOT, "public/favicon.ico"));
    expect(ico.readUInt16LE(2)).toBe(1);
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) =>
      ico.readUInt8(6 + i * 16),
    );
    expect(sizes).toEqual([16, 32, 48]);
  });

  it.each([
    ["public/apple-touch-icon.png", 180],
    ["public/logo-192.png", 192],
    ["public/logo-512.png", 512],
    ["public/logo-maskable-192.png", 192],
    ["public/logo-maskable-512.png", 512],
    ["public/badge-96.png", 96],
    ["public/logo-readme.png", 1024],
  ] as const)("%s is drawn at its exact size (%i px)", (file, px) => {
    expect(pngSize(file)).toEqual([px, px]);
  });
});
