/**
 * A type identifier as plain words, for the one case left without a name: a
 * type HealthLog has no label for (an unsupported Apple Health type, a table
 * of an imported database). `HKQuantityTypeIdentifierBodyMass` and
 * `BODY_MASS` both read "Body mass", never as the identifier.
 */
export function typeWords(raw: string): string {
  const words = raw
    .replace(/^HK[A-Za-z]*?Identifier(?=.)/, "")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-.:]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
