import { envExactly } from "@/lib/env";

/**
 * Whether this is a public demo deploy. It refuses every write, and a nightly
 * job rewrites its database.
 */
export function isDemoMode(): boolean {
  return envExactly("DEMO_MODE", "true");
}
