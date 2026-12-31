/**
 * Whether two free-text units are one: "kg", "KG" and " kg" are, "kg" and
 * "lb" are not. An entry keeps the unit it was written with, so without this
 * a metric whose unit was only respelled would lose every earlier entry.
 */
export function sameUnit(a: string, b: string): boolean {
  const bare = (unit: string) => unit.replace(/\s+/g, "").toLowerCase();
  return bare(a) === bare(b);
}
