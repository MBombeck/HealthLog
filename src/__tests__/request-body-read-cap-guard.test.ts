/**
 * A request body is read under its cap, never read whole and measured after.
 *
 * `await request.text()` (and `.arrayBuffer()`, `.blob()`) hold whatever the
 * client sends before the next line runs, so a route that wrote
 * `if (raw.length > 64 * 1024) return 413` after it had a cap on paper only:
 * the whole body was already in memory, and `length` counted UTF-16 code
 * units rather than bytes, so a multi-byte body passed at up to three times
 * the stated size. Twenty-one sites spelled it that way, among them the
 * anonymous web-vitals beacon and both webhook receivers.
 *
 * The bounded read is `readBodyText` (`src/lib/api-response.ts`), or
 * `readBodyCapped` / `readBodyBytesCapped` (`src/lib/http/read-capped.ts`)
 * for a binary body: they refuse an oversized `Content-Length` before a byte
 * is read and stop pulling the moment the running byte count passes the cap.
 * `safeJson` with `maxBytes` reads through the same helper. This guard
 * refuses a raw whole-body read of a request anywhere under `src/app` or
 * `src/lib`. `.formData()` is out of its scope: multipart uploads stream to
 * disk (`src/lib/multipart/stream-to-disk.ts`) and carry their own limits.
 *
 * Its limit: it recognises a request by the names this tree gives one
 * (`request`, `req`). A handler that names its parameter otherwise would slip
 * the matcher; the floor on the bounded reads below is what keeps a renamed
 * helper from turning the whole guard into a clean pass.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const ROOTS = ["src/app", "src/lib"] as const;

/** A whole-body read of a request object. */
const RAW_READ =
  /\b(?:request|req)\s*\.\s*(?:text|arrayBuffer|blob)\s*\(\s*\)/g;

/** A bounded read through one of the capped helpers. */
const CAPPED_READ =
  /\b(?:readBodyText|readBodyCapped|readBodyBytesCapped)\s*\(\s*(?:request|req)\b/g;

const isProductionSource = (rel: string) =>
  !rel.includes("__tests__/") && !/\.test\.tsx?$/.test(rel);

/** Every match of `pattern` in production source, as `path:line`. */
function scan(pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const root of ROOTS) {
    const absolute = join(process.cwd(), root);
    const files = walkSourceFiles(absolute, { floor: 400 }).filter(
      isProductionSource,
    );
    for (const file of files) {
      const source = stripComments(readSourceText(join(absolute, file)));
      for (const m of source.matchAll(pattern)) {
        const line = source.slice(0, m.index).split("\n").length;
        hits.push(`${root}/${file}:${line}`);
      }
    }
  }
  return hits;
}

describe("request bodies are read under their cap", () => {
  it("recognises the raw read it refuses", () => {
    const refused = [
      "const raw = await request.text();",
      "const body = await request.arrayBuffer();",
      "await req.blob()",
    ];
    for (const sample of refused) {
      expect([...sample.matchAll(RAW_READ)]).toHaveLength(1);
    }
    expect([...`await readBodyText(request, 1024)`.matchAll(RAW_READ)]).toEqual(
      [],
    );
  });

  it("finds the bounded reads the tree routes through", () => {
    // Twenty-one call sites moved onto the helpers when the guard was
    // written. Matching far fewer means the matcher, not the code, changed.
    requireFloor("bounded request-body reads", scan(CAPPED_READ), 20);
  });

  it("reads no request body whole", () => {
    expect(scan(RAW_READ)).toEqual([]);
  });
});
