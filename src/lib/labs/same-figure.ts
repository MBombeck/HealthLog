/** Equal but for the rounding a conversion and back, or a client, leaves. */
export function sameFigure(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.abs(b) * 1e-12;
}

/**
 * A number an edit sends, or the stored one when that is what it repeats. A
 * converted number needs 17 digits and a client may show and send back 15;
 * that is no edit, and the stored digits stay.
 */
export function asStored<T extends number | null | undefined>(
  sent: T,
  held: number | null,
): T | number {
  return sent != null && held !== null && sameFigure(sent, held) ? held : sent;
}
