/**
 * The Drive wire against the in-memory Drive (#1617): the signed assertion
 * Google would accept, a token refreshed when it expires mid-read, the folder
 * listed across pages, and the retry rules for 429, 5xx and Drive's own
 * rate-limit 403. Waits are recorded, not slept.
 */
import { describe, expect, it } from "vitest";

import {
  DriveClient,
  DriveError,
  DRIVE_MAX_TRIES,
  retryDelayMs,
} from "../drive-client";
import {
  createFakeDrive,
  FAKE_FOLDER_ID,
  makeServiceAccount,
  PDF,
} from "./fake-drive";

const account = makeServiceAccount();

function setup() {
  const drive = createFakeDrive(account.publicKeyPem);
  const waits: number[] = [];
  const client = new DriveClient(account.key, {
    transport: drive.transport,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { drive, client, waits };
}

async function listAll(client: DriveClient) {
  const pages: string[][] = [];
  for await (const page of client.listFolder(FAKE_FOLDER_ID)) {
    pages.push(page.map((f) => f.name));
  }
  return pages;
}

describe("the service account's token", () => {
  it("is fetched with a signed assertion the token endpoint verifies", async () => {
    const { drive, client } = setup();
    await client.checkFolder(FAKE_FOLDER_ID);
    expect(drive.state.tokensIssued).toBe(1);
    // The key file named another token endpoint; it was never dialled.
    expect(
      drive.state.requests.every(
        (r) => new URL(r.url).origin !== "https://attacker.example",
      ),
    ).toBe(true);
  });

  it("is fetched again when Drive answers 401 mid-read, once", async () => {
    const { drive, client } = setup();
    drive.state.pageSize = 1;
    drive.state.files = [
      {
        id: "fileAAAAAAAAAA",
        name: "a.pdf",
        mimeType: "application/pdf",
        bytes: PDF("a"),
      },
      {
        id: "fileBBBBBBBBBB",
        name: "b.pdf",
        mimeType: "application/pdf",
        bytes: PDF("b"),
      },
    ];
    const pages: string[][] = [];
    for await (const page of client.listFolder(FAKE_FOLDER_ID)) {
      pages.push(page.map((f) => f.name));
      // An hour passes between the first and the second page.
      drive.expireTokens();
    }
    expect(pages).toEqual([["a.pdf"], ["b.pdf"]]);
    expect(drive.state.tokensIssued).toBe(2);
  });

  it("ends auth_refused when the token endpoint refuses the key", async () => {
    const { drive, client } = setup();
    drive.state.refuseAssertions = true;
    await expect(client.checkFolder(FAKE_FOLDER_ID)).rejects.toMatchObject({
      outcome: "auth_refused",
    });
  });
});

describe("the folder", () => {
  it("is listed page by page until Drive stops handing out a page token", async () => {
    const { drive, client } = setup();
    drive.state.pageSize = 2;
    drive.state.files = ["1", "2", "3", "4", "5"].map((n) => ({
      id: `file${n.repeat(10)}`,
      name: `${n}.pdf`,
      mimeType: "application/pdf",
      bytes: PDF(n),
    }));
    expect(await listAll(client)).toEqual([
      ["1.pdf", "2.pdf"],
      ["3.pdf", "4.pdf"],
      ["5.pdf"],
    ]);
  });

  it("is folder_not_found when it is not shared with the account", async () => {
    const { drive, client } = setup();
    drive.state.shared = false;
    const err = await client.checkFolder(FAKE_FOLDER_ID).catch((e) => e);
    expect(err).toBeInstanceOf(DriveError);
    expect(err.outcome).toBe("folder_not_found");
  });

  it("is not_a_folder when the id names a file", async () => {
    const { drive, client } = setup();
    drive.state.folderMimeType = "application/pdf";
    await expect(client.checkFolder(FAKE_FOLDER_ID)).rejects.toMatchObject({
      outcome: "not_a_folder",
    });
  });

  it("refuses an id outside Drive's alphabet before any request", async () => {
    const { drive, client } = setup();
    await expect(client.checkFolder("../../etc")).rejects.toMatchObject({
      outcome: "folder_not_found",
    });
    expect(drive.state.requests).toHaveLength(0);
  });

  it("downloads a file's bytes", async () => {
    const { drive, client } = setup();
    drive.state.files = [
      {
        id: "fileAAAAAAAAAA",
        name: "a.pdf",
        mimeType: "application/pdf",
        bytes: PDF("a"),
      },
    ];
    const response = await client.download("fileAAAAAAAAAA");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PDF("a"));
  });
});

describe("retries", () => {
  it("waits out a 429 with Retry-After and carries on", async () => {
    const { drive, client, waits } = setup();
    drive.state.failNext = [{ status: 429, retryAfter: "3" }];
    await client.checkFolder(FAKE_FOLDER_ID);
    expect(waits).toEqual([3000]);
  });

  it("doubles the wait on a 5xx without Retry-After", async () => {
    const { drive, client, waits } = setup();
    drive.state.failNext = [{ status: 503 }, { status: 500 }];
    await client.checkFolder(FAKE_FOLDER_ID);
    expect(waits).toEqual([1000, 2000]);
  });

  it("treats Drive's rate-limit 403 as a 429", async () => {
    const { drive, client, waits } = setup();
    drive.state.failNext = [
      {
        status: 403,
        body: { error: { errors: [{ reason: "userRateLimitExceeded" }] } },
      },
    ];
    await client.checkFolder(FAKE_FOLDER_ID);
    expect(waits).toHaveLength(1);
  });

  it("ends rate_limited once every try was a 429", async () => {
    const { drive, client, waits } = setup();
    drive.state.failNext = Array.from({ length: DRIVE_MAX_TRIES }, () => ({
      status: 429,
    }));
    await expect(client.checkFolder(FAKE_FOLDER_ID)).rejects.toMatchObject({
      outcome: "rate_limited",
    });
    expect(waits).toHaveLength(DRIVE_MAX_TRIES - 1);
  });

  it("names a Drive API switched off in the key's project", async () => {
    const { drive, client } = setup();
    drive.state.failNext = [
      {
        status: 403,
        body: { error: { errors: [{ reason: "accessNotConfigured" }] } },
      },
    ];
    await expect(client.checkFolder(FAKE_FOLDER_ID)).rejects.toMatchObject({
      outcome: "api_disabled",
    });
  });

  it("caps Retry-After at thirty seconds", () => {
    expect(retryDelayMs(0, "3600")).toBe(30_000);
    expect(retryDelayMs(5, null)).toBe(30_000);
  });
});
