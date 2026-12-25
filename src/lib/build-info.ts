import packageJson from "../../package.json";

/**
 * The running image's provenance, one reading for every surface that names it
 * (`/api/version`, wide events, the admin status, backups, the support report,
 * the FHIR documents). The Dockerfile stamps the three values as build args
 * from the publishing workflow, so they describe the image, not whatever the
 * deploy tool checked out beside it: Coolify sets `SOURCE_COMMIT` to the
 * compose repository's head, which on an instance that runs a nightly names a
 * different branch. Local `pnpm dev` sets none of them; the version falls back
 * to `package.json` and the other two stay `null`.
 */
export function appVersion(env?: NodeJS.ProcessEnv): string {
  // Without an explicit env, read the literal member expression: next.config
  // inlines it with the package.json version at build time, which is what
  // `/api/version` has always answered and what the PWA shell compares
  // against. The runtime build arg differs (a leading `v`, a nightly suffix).
  const raw = env
    ? env.NEXT_PUBLIC_APP_VERSION?.trim()
    : process.env.NEXT_PUBLIC_APP_VERSION?.trim();
  return raw || packageJson.version;
}

/** The short commit the image was built from, or `null` outside an image. */
export function appBuildSha(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return env.NEXT_PUBLIC_APP_BUILD_SHA?.trim() || null;
}

/** When the image was built, ISO 8601, or `null` outside an image. */
export function appBuiltAt(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return env.NEXT_PUBLIC_APP_BUILT_AT?.trim() || null;
}
