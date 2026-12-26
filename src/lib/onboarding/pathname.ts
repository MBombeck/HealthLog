/**
 * Whether a pathname is the setup flow's. The auth shell paints these screens
 * without the app chrome, and asks on every page, so this stays apart from the
 * wizard's step tables.
 */
export function isOnboardingPathname(pathname: string): boolean {
  return pathname === "/onboarding" || pathname.startsWith("/onboarding/");
}
