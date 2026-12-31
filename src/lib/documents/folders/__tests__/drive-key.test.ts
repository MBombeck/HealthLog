/**
 * Reading a service account key (#1617): what is kept, what is refused, and
 * that the signed assertion verifies against the account's public key.
 */
import { createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  DRIVE_READONLY_SCOPE,
  GOOGLE_TOKEN_URL,
  parseServiceAccountKey,
  signAssertion,
} from "../drive-key";
import { driveFolderIdFrom, folderFileRole } from "../types";
import { FAKE_SA_EMAIL, makeServiceAccount } from "./fake-drive";

const account = makeServiceAccount();

describe("parseServiceAccountKey", () => {
  it("keeps the address, the key id and the private key, nothing else", () => {
    const read = parseServiceAccountKey(account.json);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(Object.keys(read.key).sort()).toEqual([
      "clientEmail",
      "privateKeyId",
      "privateKeyPem",
    ]);
    expect(read.key.clientEmail).toBe(FAKE_SA_EMAIL);
  });

  it("refuses what is not a service account key", () => {
    expect(parseServiceAccountKey("not json")).toEqual({
      ok: false,
      reason: "invalid_json",
    });
    const user = JSON.parse(account.json);
    user.type = "authorized_user";
    expect(parseServiceAccountKey(JSON.stringify(user))).toMatchObject({
      ok: false,
      reason: "not_service_account",
    });
    const foreign = JSON.parse(account.json);
    foreign.client_email = "someone@example.com";
    expect(parseServiceAccountKey(JSON.stringify(foreign))).toMatchObject({
      ok: false,
      reason: "not_service_account",
    });
    const broken = JSON.parse(account.json);
    broken.private_key =
      "-----BEGIN PRIVATE KEY-----\nnope\n-----END PRIVATE KEY-----\n";
    expect(parseServiceAccountKey(JSON.stringify(broken))).toMatchObject({
      ok: false,
      reason: "bad_key",
    });
  });

  it("refuses an oversized file without parsing it", () => {
    expect(parseServiceAccountKey("x".repeat(20_000))).toMatchObject({
      ok: false,
    });
  });
});

describe("signAssertion", () => {
  it("signs RS256 claims for the fixed token endpoint and the read-only scope", () => {
    const now = new Date("2026-12-07T10:00:00Z");
    const jwt = signAssertion(account.key, now);
    const [h, c, s] = jwt.split(".");
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    expect(header).toMatchObject({ alg: "RS256", typ: "JWT" });
    expect(claims).toEqual({
      iss: FAKE_SA_EMAIL,
      scope: DRIVE_READONLY_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: now.getTime() / 1000,
      exp: now.getTime() / 1000 + 3600,
    });
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${h}.${c}`),
        createPublicKey(account.publicKeyPem),
        Buffer.from(s, "base64url"),
      ),
    ).toBe(true);
  });
});

describe("driveFolderIdFrom", () => {
  it("takes an id or a Drive folder link, nothing else", () => {
    const id = "1AbCdEfGhIjKlMnOpQrStUvWx";
    expect(driveFolderIdFrom(id)).toBe(id);
    expect(
      driveFolderIdFrom(
        `https://drive.google.com/drive/folders/${id}?usp=sharing`,
      ),
    ).toBe(id);
    expect(
      driveFolderIdFrom(`https://drive.google.com/drive/u/0/folders/${id}`),
    ).toBe(id);
    expect(driveFolderIdFrom(`https://evil.example/drive/folders/${id}`)).toBe(
      null,
    );
    expect(driveFolderIdFrom("short")).toBe(null);
  });
});

describe("folderFileRole", () => {
  it("takes documents by extension and any ZIP as an archive, by name or type", () => {
    expect(folderFileRole("Lab 2026-03.PDF")).toBe("document");
    expect(folderFileRole("scan.heic")).toBe("document");
    expect(folderFileRole("Health Connect.zip")).toBe("archive");
    expect(folderFileRole("other.ZIP")).toBe("archive");
    expect(folderFileRole("Health Connect", "application/zip")).toBe("archive");
    expect(folderFileRole("Health Connect", "text/plain")).toBe(null);
    expect(folderFileRole(".hidden.zip", "application/zip")).toBe(null);
    expect(folderFileRole("notes.docx")).toBe(null);
    expect(folderFileRole(".hidden.pdf")).toBe(null);
    expect(folderFileRole("pdf")).toBe(null);
  });
});
