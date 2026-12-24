/**
 * The document title's shape, shared by the client layer
 * (`route-title.ts`) and the metadata of pages outside the navigation
 * (`route-title-metadata.ts`).
 */
const APP_TITLE = "HealthLog";

/** `"Labs"` reads `"Labs | HealthLog"`, as the legal pages' titles do. */
export function formatDocumentTitle(name: string | null | undefined): string {
  const trimmed = name?.trim();
  return trimmed ? `${trimmed} | ${APP_TITLE}` : APP_TITLE;
}
