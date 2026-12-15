/**
 * A settings surface never shows the server's prose for a refusal.
 *
 * Every error envelope carries `meta.errorCode`, and the catalogue holds the
 * sentence for it in every locale (`localizedApiError`, `channelSaveError`).
 * The envelope's `error` string is English, written for logs, and an
 * `ApiError`'s `message` is that same string. The Telegram form showed it
 * raw while the switch beside it read the code; a dozen other settings cards
 * did the same. A refused response is read with `readApiError` and shown
 * through the catalogue.
 *
 * Two shapes are refused under the settings trees: reading `error` off a
 * parsed response (`json.error`, `body?.error`, `(await res.json()).error`)
 * and reading an error's `message` (`err.message`). A comparison with a
 * client-side marker (`err.message === "X"`) is not a display and passes.
 * The exemptions below hold messages the client wrote itself in the reader's
 * language; each names why.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder, stripComments } from "./helpers/source-files";

/** Root (under `src/`) -> the least number of source files it holds. */
const ROOTS: Record<string, number> = {
  "components/settings": 200,
  "app/settings": 3,
};

/** File -> why its `err.message` is a sentence the client wrote. */
const MESSAGE_EXEMPT: Record<string, string> = {
  // `auth.reproof.sign_in_again` is raised by the re-proof flow itself, with
  // the catalogue's `settings.reproof.signInAgain` as its message.
  "components/settings/security-section/use-recent-proof.tsx": "client-made",
  "components/settings/access/grant-invite-card.tsx": "client-made",
  // `ReportRequestError` carries a sentence the panel translated.
  "components/settings/report-selection/selection-panel.tsx": "client-made",
};

const ENVELOPE_ERROR =
  /\b(?:json|body|data|payload|result|response|res|envelope)\??\.error\b(?!\s*\()|\.json\(\)\)\??\.error\b/g;
const ERROR_MESSAGE =
  /\b(?:err|error|e|failure|cause|ex)\??\.message\b(?!\s*[!=]==)/g;

function rawErrorReads(source: string, exemptMessage = false): string[] {
  const found = [...source.matchAll(ENVELOPE_ERROR)].map((m) => m[0]);
  if (!exemptMessage) {
    found.push(...[...source.matchAll(ERROR_MESSAGE)].map((m) => m[0]));
  }
  return found;
}

const files = Object.entries(ROOTS).flatMap(([root, floor]) =>
  readSourceFolder(`src/${root}`, {
    floor,
    include: (rel) => !rel.includes("__tests__/") && !rel.includes(".test."),
  }).map(([rel, text]) => ({
    file: `${root}/${rel}`,
    source: stripComments(text, rel),
  })),
);

describe("settings surfaces show the catalogue, not the server's prose", () => {
  it("recognises every raw read", () => {
    expect(rawErrorReads("setError(json.error || t(k));")).toHaveLength(1);
    expect(rawErrorReads("text = body?.error ?? t(k);")).toHaveLength(1);
    expect(rawErrorReads("m((await res.json()).error);")).toHaveLength(1);
    expect(rawErrorReads("setError(err.message);")).toHaveLength(1);
    expect(rawErrorReads('if (err.message === "X") return;')).toHaveLength(0);
    expect(rawErrorReads("t(errorKeyOf(places.error))")).toHaveLength(0);
  });

  it("walks the settings trees", () => {
    for (const file of Object.keys(MESSAGE_EXEMPT)) {
      expect(files.map((f) => f.file)).toContain(file);
    }
  });

  it("finds no raw error text in a settings component", () => {
    const offenders = files.flatMap(({ file, source }) =>
      rawErrorReads(source, file in MESSAGE_EXEMPT).map(
        (read) => `${file}: ${read}`,
      ),
    );
    expect(offenders).toEqual([]);
  });
});
