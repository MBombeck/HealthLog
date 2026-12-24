/**
 * The events a person is shown a switch for: what their role can receive,
 * without the events of a module they switched off.
 *
 * A guardian is told about the profile they manage, on their own channels and
 * by their own switches. Such an event keeps its row while the module is on
 * for one of those profiles, or a reminder for a child could not be turned
 * off by a parent who takes nothing themselves.
 */
import { prisma } from "@/lib/db";
import { resolveModuleMap } from "@/lib/modules/gate";
import { isSurfaceVisible } from "@/lib/modules/surface";
import {
  eventTypesForRole,
  isSentEventType,
  MANAGED_GUARDIAN_FANOUT_EVENTS,
  type SentEventType,
} from "@/lib/notifications/types";
import { activeGuardianWhere } from "@/lib/managed-profiles/lifecycle";

export async function shownEventTypes(user: {
  id: string;
  role: string;
}): Promise<SentEventType[]> {
  const listed = eventTypesForRole(user.role);
  const shownBy = async (userId: string) => {
    const modules = await resolveModuleMap(userId);
    return (type: SentEventType) =>
      isSurfaceVisible(`notification:${type}`, modules);
  };
  const shown = new Set(listed.filter(await shownBy(user.id)));
  const guarded = MANAGED_GUARDIAN_FANOUT_EVENTS.flatMap((type) =>
    isSentEventType(type) && !shown.has(type) ? [type] : [],
  );
  if (guarded.length > 0) {
    const profiles = await prisma.accountGrant.findMany({
      where: {
        granteeId: user.id,
        ...activeGuardianWhere(new Date()),
        grantor: { managedProfileAt: { not: null } },
      },
      orderBy: { id: "asc" },
      select: { grantorId: true },
    });
    for (const { grantorId } of profiles) {
      for (const type of guarded.filter(await shownBy(grantorId))) {
        shown.add(type);
      }
    }
  }
  return listed.filter((type) => shown.has(type));
}
