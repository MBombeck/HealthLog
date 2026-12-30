import { describe, expect, it } from "vitest";

import { productionSources, readSrc } from "./helpers/source-metrics";

/**
 * A notice claims its event before it is sent, so two workers never send it
 * twice. The claim then has to go back when the delivery fails, or the one
 * notice is lost: a visit reminder was, on a single failed attempt.
 *
 * Every file that claims also releases, or stands below with the reason. The
 * matcher sees that a release is there, not which outcome it hangs on; the
 * tests of each producer say that.
 */
const KEEPS_ITS_CLAIM: Readonly<Record<string, string>> = {
  "lib/jobs/reminder/medication-reminder-check.ts":
    "the next phase of the dose sends again under a key of its own",
  "lib/notifications/channel-state.ts":
    "claims a failure, not a notice: the same notice counts once",
};

const CLAIMS = /\bclaimNotificationEvent\(/;
const RELEASES =
  /\breleaseNotificationEvent\(|\bnotificationEvent\s*\.deleteMany\(/;

describe("a claimed notice that was not delivered", () => {
  const claiming = productionSources().filter(
    (rel) =>
      rel !== "lib/notifications/reminder-dedup.ts" &&
      CLAIMS.test(readSrc(rel)),
  );

  it("is given back by every producer", () => {
    expect(claiming.length).toBeGreaterThan(10);
    const keeping = claiming.filter((rel) => !RELEASES.test(readSrc(rel)));
    expect(keeping).toEqual(Object.keys(KEEPS_ITS_CLAIM));
  });
});
