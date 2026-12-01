#!/usr/bin/env node
/**
 * Every static copy of the HealthLog mark, generated from the one geometry
 * the inline `Logo` draws (`src/components/ui/logo-mark.json`):
 *
 *   public/favicon.svg              ink switches with prefers-color-scheme
 *   public/favicon.ico              16, 32 and 48 px on the light page tone,
 *                                   for clients that do not take the SVG
 *   public/apple-touch-icon.png     180 px, opaque (Safari ignores alpha)
 *   public/logo-192.png, -512.png   manifest "any", opaque
 *   public/logo-maskable-*.png      manifest "maskable", mark in the safe zone
 *   public/badge-96.png             notification badge, transparent
 *   public/logo-readme{,-dark}.svg  README marks, and logo-readme.png
 *
 * Each raster is drawn by Chromium from the SVG at its exact pixel size, never
 * scaled from another raster. Before writing anything the script checks that
 * the pulse line keeps at least one stroke width of air to the outline on
 * every side, and refuses to write if it does not.
 *
 *   node scripts/brand/generate-icons.mjs
 *
 * The iOS app icon and the Wallet pass images are not made here: the first
 * lives in its own repository, the second is pinned by the signing service
 * (`scripts/wallet/generate-pass-assets.mjs`).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MARK = JSON.parse(
  readFileSync(join(ROOT, "src/components/ui/logo-mark.json"), "utf8"),
);
const PUBLIC = join(ROOT, "public");

/** The ink (`--primary`) and page tone (`--background`), light and dark. */
const INK_LIGHT = "#42403C";
const INK_DARK = "#EBEBF5";
const PAGE_LIGHT = "#F2F0EB";
const PAGE_DARK = "#101113";
const RING_LIGHT = "#DCD8D0";
const RING_DARK = "#383B4C";

/** The mark's two shapes, in the 24-unit box, in a given colour. */
function shapes(ink) {
  return [
    `<path d="${MARK.heart}" fill="${ink}" fill-opacity="${MARK.tint}"/>`,
    `<polyline points="${MARK.pulse}"/>`,
  ].join("\n    ");
}

function strokeAttrs(ink) {
  return `fill="none" stroke="${ink}" stroke-width="${MARK.stroke}" stroke-linecap="round" stroke-linejoin="round"`;
}

function faviconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK.viewBox}" width="24" height="24">
  <style>
    .ink { color: ${INK_LIGHT}; }
    @media (prefers-color-scheme: dark) { .ink { color: ${INK_DARK}; } }
  </style>
  <g class="ink" ${strokeAttrs("currentColor")}>
    ${shapes("currentColor")}
  </g>
</svg>
`;
}

function readmeSvg(page, ring, ink) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  <circle cx="60" cy="60" r="58" fill="${page}" stroke="${ring}" stroke-width="2"/>
  <g transform="translate(24 24) scale(3)" ${strokeAttrs(ink)}>
    ${shapes(ink)}
  </g>
</svg>
`;
}

/**
 * A square raster: the 24-unit box drawn at `px`, the mark taking `scale` of
 * the side, centred, on `bg` (or transparent when `bg` is null).
 */
function rasterSvg(px, { bg, scale = 1, ink = INK_LIGHT }) {
  const side = 24 / scale;
  const off = (side - 24) / 2;
  const back = bg
    ? `<rect x="${-off}" y="${-off}" width="${side}" height="${side}" fill="${bg}"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-off} ${-off} ${side} ${side}" width="${px}" height="${px}">
  ${back}
  <g ${strokeAttrs(ink)}>
    ${shapes(ink)}
  </g>
</svg>`;
}

/** An ICO container around PNG frames (Vista and later read PNG frames). */
function ico(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const dir = Buffer.alloc(16 * frames.length);
  let offset = 6 + dir.length;
  frames.forEach(({ px, png }, i) => {
    const o = i * 16;
    dir.writeUInt8(px >= 256 ? 0 : px, o);
    dir.writeUInt8(px >= 256 ? 0 : px, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...frames.map((f) => f.png)]);
}

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });

  // The air between the pulse line and the outline: the closest pair of
  // points on the two centre lines, less half a stroke on each side, must be
  // at least one stroke width.
  const centre = await page.evaluate(({ viewBox, heart, pulse }) => {
    document.body.innerHTML = `<svg viewBox="${viewBox}"><path id="h" d="${heart}"/><polyline id="p" points="${pulse}"/></svg>`;
    const sample = (el) => {
      const out = [];
      const n = el.getTotalLength();
      for (let s = 0; s <= n; s += 0.01) {
        const q = el.getPointAtLength(s);
        out.push([q.x, q.y]);
      }
      return out;
    };
    const h = sample(document.getElementById("h"));
    const p = sample(document.getElementById("p"));
    let best = Infinity;
    for (const [x, y] of p)
      for (const [u, v] of h) best = Math.min(best, Math.hypot(x - u, y - v));
    return best;
  }, MARK);
  const gap = centre - MARK.stroke;
  if (gap < MARK.stroke) {
    await browser.close();
    throw new Error(
      `pulse line is ${gap.toFixed(2)} units from the outline, less than the stroke width ${MARK.stroke}`,
    );
  }
  console.log(`gap between pulse line and outline: ${gap.toFixed(2)} units`);

  async function png(px, opts) {
    await page.setViewportSize({ width: px, height: px });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${rasterSvg(px, opts)}</body></html>`,
    );
    return page.screenshot({
      clip: { x: 0, y: 0, width: px, height: px },
      omitBackground: !opts.bg,
    });
  }

  const opaque = { bg: PAGE_LIGHT, scale: 0.84 };
  // Maskable: the mark inside the 80 % safe circle, as the platforms crop.
  const maskable = { bg: PAGE_LIGHT, scale: 0.6 };
  const outputs = {
    "apple-touch-icon.png": await png(180, opaque),
    "logo-192.png": await png(192, opaque),
    "logo-512.png": await png(512, opaque),
    "logo-maskable-192.png": await png(192, maskable),
    "logo-maskable-512.png": await png(512, maskable),
    "badge-96.png": await png(96, { bg: null }),
  };

  await page.setViewportSize({ width: 1024, height: 1024 });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:transparent">${readmeSvg(PAGE_LIGHT, RING_LIGHT, INK_LIGHT).replace('width="120" height="120"', 'width="1024" height="1024"')}</body></html>`,
  );
  outputs["logo-readme.png"] = await page.screenshot({
    clip: { x: 0, y: 0, width: 1024, height: 1024 },
    omitBackground: true,
  });

  const frames = [];
  for (const px of [16, 32, 48])
    frames.push({ px, png: await png(px, { bg: PAGE_LIGHT }) });
  outputs["favicon.ico"] = ico(frames);
  await browser.close();

  outputs["favicon.svg"] = faviconSvg();
  outputs["logo-readme.svg"] = readmeSvg(PAGE_LIGHT, RING_LIGHT, INK_LIGHT);
  outputs["logo-readme-dark.svg"] = readmeSvg(PAGE_DARK, RING_DARK, INK_DARK);

  for (const [name, data] of Object.entries(outputs)) {
    writeFileSync(join(PUBLIC, name), data);
    console.log(`wrote public/${name}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
