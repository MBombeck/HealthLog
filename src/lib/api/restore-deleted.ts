import { apiPost } from "@/lib/api/api-fetch";

/**
 * Bring deleted rows back through a list's restore route.
 *
 * The routes answer `{ restored }` with 200 and leave a row deleted when it
 * may not come back: a lab value whose marker changed its unit since, a night
 * that has another entry by now. An undo that brought nothing back is a
 * failure to the person who tapped it, so it throws and the caller's error
 * toast says so.
 */
export async function restoreDeleted(
  route: string,
  ids: string[],
): Promise<void> {
  const { restored } = await apiPost<{ restored: number }>(route, { ids });
  if (restored === 0) throw new Error("nothing was restored");
}
