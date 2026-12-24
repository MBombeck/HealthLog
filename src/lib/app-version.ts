/**
 * What build is running, for `/api/version` and the admin status alike. The
 * status read `npm_package_version`, which nothing sets in the image, and said
 * 0.1.0.
 *
 * The build arg wins over package.json so the version cannot drift from the
 * release tag: the publish workflow passes `NEXT_PUBLIC_APP_VERSION`, and a
 * BuildKit layer cached from the previous release would otherwise ship that
 * release's string. A local `pnpm dev` sets none of the three and falls back
 * to package.json and null.
 */
import packageJson from "../../package.json";

export function appVersion(): {
  version: string;
  buildSha: string | null;
  builtAt: string | null;
} {
  return {
    version: process.env.NEXT_PUBLIC_APP_VERSION?.trim() || packageJson.version,
    buildSha: process.env.NEXT_PUBLIC_APP_BUILD_SHA?.trim() || null,
    builtAt: process.env.NEXT_PUBLIC_APP_BUILT_AT?.trim() || null,
  };
}
