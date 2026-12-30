/**
 * A form whose bytes were read and counted first (`readBoundedBody`,
 * `readBodyBytesCapped`): the platform's own parser holds the whole body and
 * counts nothing. The bytes go in as they are; a `Blob` would copy them.
 *
 * The `Content-Type` is taken from the request here and nowhere else. It
 * carries the boundary, which is case-sensitive: Chrome and Safari write
 * `----WebKitFormBoundary…`, so a header lowercased for a comparison no longer
 * matches the body.
 */
export function formDataFromBytes(
  request: { headers: Headers },
  bytes: Uint8Array<ArrayBuffer>,
): Promise<FormData> {
  return new Response(bytes, {
    headers: { "content-type": request.headers.get("content-type") ?? "" },
  }).formData();
}
