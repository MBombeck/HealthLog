import { describe, expect, it } from "vitest";

import {
  CHUNK_MAX_JWS,
  SINGLE_QR_MAX_JWS,
  healthCardQrSegments,
  healthCardQrStrings,
  numericDecode,
  numericEncode,
} from "../qr";

describe("shc:/ numeric encoding", () => {
  it("encodes ord(c) - 45 as two digits (the specification's example)", () => {
    // "X" is 88, 88 - 45 = 43; "-" is 45 → "00"; "z" is 122 → "77".
    expect(numericEncode("X")).toBe("43");
    expect(numericEncode("-")).toBe("00");
    expect(numericEncode("z")).toBe("77");
    expect(numericEncode("eyJ")).toBe("567629");
  });

  it("round-trips every base64url character and the dot", () => {
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.";
    expect(numericDecode(numericEncode(alphabet))).toBe(alphabet);
  });

  it("refuses a character outside the range", () => {
    expect(() => numericEncode(" ")).toThrow();
    expect(() => numericDecode("123")).toThrow();
  });
});

describe("one QR code or balanced chunks", () => {
  it("keeps a card of up to 1195 characters in one code", () => {
    const jws = "a".repeat(SINGLE_QR_MAX_JWS);
    const qr = healthCardQrStrings(jws);
    expect(qr).toHaveLength(1);
    expect(qr[0].startsWith("shc:/")).toBe(true);
    expect(numericDecode(qr[0].slice(5))).toBe(jws);
  });

  it("splits a longer card into balanced chunks of at most 1191", () => {
    const jws = "b".repeat(SINGLE_QR_MAX_JWS + 1);
    const qr = healthCardQrStrings(jws);
    expect(qr).toHaveLength(2);
    const parts = qr.map((s, i) => {
      const m = /^shc:\/(\d+)\/(\d+)\/(\d+)$/.exec(s);
      expect(m).not.toBeNull();
      expect(Number(m![1])).toBe(i + 1);
      expect(Number(m![2])).toBe(2);
      return numericDecode(m![3]);
    });
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(CHUNK_MAX_JWS);
    expect(Math.abs(parts[0].length - parts[1].length)).toBeLessThanOrEqual(1);
    expect(parts.join("")).toBe(jws);
  });

  it("puts the prefix in byte mode and the digits in numeric mode", async () => {
    const [prefix, digits] = healthCardQrSegments("shc:/5676");
    expect(prefix.mode).toBe("byte");
    expect(new TextDecoder().decode(prefix.data)).toBe("shc:/");
    expect(digits).toEqual({ data: "5676", mode: "numeric" });
    const [chunk] = healthCardQrSegments("shc:/1/2/5676");
    expect(new TextDecoder().decode(chunk.data)).toBe("shc:/1/2/");
    expect(() => healthCardQrSegments("https://x")).toThrow();
    // The segments draw a code of version 22 or less for a full-size card.
    const QRCode = (await import("qrcode")).default;
    const full = healthCardQrStrings("a".repeat(SINGLE_QR_MAX_JWS))[0];
    const code = QRCode.create(healthCardQrSegments(full), {
      errorCorrectionLevel: "L",
    });
    expect(code.version).toBeLessThanOrEqual(22);
  });
});
