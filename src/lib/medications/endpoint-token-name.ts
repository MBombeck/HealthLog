/**
 * The name of the token a medication's own endpoint is given. The owner reads
 * the medication in it; an admin's list of everybody's tokens does not.
 */
const PREFIX = "API Endpoint";

export function endpointTokenName(medicationName: string): string {
  return `${PREFIX}: ${medicationName}`;
}

/** A token's name as somebody other than its owner may read it. */
export function tokenNameForAdmin(name: string): string {
  return name.startsWith(`${PREFIX}: `) ? PREFIX : name;
}
