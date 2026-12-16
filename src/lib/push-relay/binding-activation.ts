/**
 * The Live Activity pass's side of the binding rule (`binding-proof.ts`):
 * whether a device's binding is active, after the activating push when one
 * is due.
 */
import { bindingProvenActive } from "@/lib/push-relay/binding-proof";
import {
  activateRelayBinding,
  relayActivationDue,
} from "@/lib/push-relay/medication-pushes";

/**
 * Whether the relay holds the device's binding as active, after one
 * activating push when none went within its retry window and the device is
 * not idle (`binding-proof.ts`). Apple's answer comes back in the same call,
 * so a binding that activates now takes its start in the same pass.
 */
export async function bindingReady(
  device: { id: string; userId: string },
  now: Date,
  idle: boolean,
  proven?: boolean,
): Promise<boolean> {
  if (proven ?? (await bindingProvenActive(device.id))) return true;
  if (idle) return false;
  if (!(await relayActivationDue(device.id, now))) return false;
  await activateRelayBinding(device.userId, device.id, now);
  return bindingProvenActive(device.id);
}
