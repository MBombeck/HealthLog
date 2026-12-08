/**
 * The `shc:/` QR form of a SMART Health Card (#1437). Pure, no Node imports:
 * the issue route builds the strings, the page turns them into QR codes.
 *
 * Each JWS character `c` becomes the two digits of `ord(c) - 45`, so the whole
 * card is numeric and packs into a QR code's numeric mode; the `shc:/` prefix
 * (and a chunk's `i/n/`) is the only byte-mode part. A JWS of up to 1195
 * characters fits one QR code of at most version 22. A longer one is split
 * into balanced chunks of at most 1191 characters, `shc:/i/n/<digits>`. The
 * specification has deprecated chunking because few readers support it, so a
 * card that needs it should be made smaller; the file download carries any
 * size.
 */

export const SINGLE_QR_MAX_JWS = 1195;
export const CHUNK_MAX_JWS = 1191;

/** `ord(c) - 45` as two digits, for every character of a JWS. */
export function numericEncode(jws: string): string {
  let out = "";
  for (let i = 0; i < jws.length; i++) {
    const n = jws.charCodeAt(i) - 45;
    if (n < 0 || n > 99) {
      throw new Error("a JWS holds only base64url characters and dots");
    }
    out += n < 10 ? `0${n}` : String(n);
  }
  return out;
}

/** The inverse of `numericEncode`. */
export function numericDecode(digits: string): string {
  if (!/^(\d\d)*$/.test(digits)) throw new Error("odd or non-numeric payload");
  let out = "";
  for (let i = 0; i < digits.length; i += 2) {
    out += String.fromCharCode(Number(digits.slice(i, i + 2)) + 45);
  }
  return out;
}

/** The `shc:/` strings a card is shown as: one, or balanced chunks. */
export function healthCardQrStrings(jws: string): string[] {
  if (jws.length <= SINGLE_QR_MAX_JWS) return [`shc:/${numericEncode(jws)}`];
  const count = Math.ceil(jws.length / CHUNK_MAX_JWS);
  const size = Math.ceil(jws.length / count);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const part = jws.slice(i * size, (i + 1) * size);
    out.push(`shc:/${i + 1}/${count}/${numericEncode(part)}`);
  }
  return out;
}

/**
 * The two QR segments for one `shc:/` string: the prefix in byte mode, the
 * digits in numeric mode, as the specification requires. The shape is the
 * `qrcode` package's segment list.
 */
export function healthCardQrSegments(
  qr: string,
): [{ data: Uint8Array; mode: "byte" }, { data: string; mode: "numeric" }] {
  const match = /^(shc:\/(?:\d+\/\d+\/)?)(\d+)$/.exec(qr);
  if (!match) throw new Error("not a shc:/ string");
  return [
    { data: new TextEncoder().encode(match[1]), mode: "byte" },
    { data: match[2], mode: "numeric" },
  ];
}
