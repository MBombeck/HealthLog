/**
 * How long a deleted account stays in the dumps stands only behind the (i) of
 * the "On this server" card, so the card has to put it there.
 */
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import type { DatabaseBackupHealth } from "@/lib/database-backup/health";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { BackupsSection } from "../backups-section";

const DATABASE: DatabaseBackupHealth = {
  enabled: true,
  directory: "/var/lib/healthlog/backups",
  keepNightly: 7,
  localDirWritable: true,
  localPersistent: true,
  localReason: "volume",
  offhostConfigured: true,
  lastGood: null,
  lastFailure: null,
  offhost: { lastUploadAt: null, failure: null },
};

const info = () =>
  document.querySelector<HTMLElement>('[data-hint="settings-card-info"]');

it("says behind the (i) how long the dumps are kept, here and off-host", async () => {
  stubFetch().on("GET", "/api/admin/backups", {
    data: {
      rows: [],
      preWipeCopyDays: 14,
      database: DATABASE,
      offhost: {
        configured: true,
        lifecycle: {
          state: "configured",
          expirationDays: 30,
          database: { state: "configured", expirationDays: 30 },
        },
      },
    },
  });
  await renderWithApp(<BackupsSection />, { user: { role: "ADMIN" } });

  await expect.poll(info).toBeTruthy();
  await userEvent.click(info()!);
  await expect
    .poll(() => document.body.textContent)
    .toContain("the newest 7 nightly dumps are kept on this server");
  expect(document.body.textContent).toContain(
    "Off-host copies are removed after 30 days",
  );
});
