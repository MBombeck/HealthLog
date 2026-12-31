import type { UpdateChannel } from "@/lib/admin/update-channel";

export const REPOSITORY_URL = "https://github.com/MBombeck/HealthLog";

/**
 * Where to read what the running build brought. A release has its own page. An
 * edge or nightly build carries the version of the release before it, so it
 * leads to the unreleased part of the changelog at its own commit, which is
 * there before the release is and after its branch is gone. A development
 * build and a version that names no release lead nowhere: null, never a dead
 * link.
 */
export function releaseNotesUrl(
  version: string,
  buildSha: string | null,
  channel: UpdateChannel,
): string | null {
  if (channel === "development" || !buildSha) return null;
  if (channel === "edge" || channel === "nightly") {
    return /^[0-9a-f]{7,40}$/i.test(buildSha)
      ? `${REPOSITORY_URL}/blob/${buildSha}/CHANGELOG.md#unreleased`
      : null;
  }
  const release = /^v?(\d+\.\d+\.\d+(?:\.\d+)?)$/.exec(version)?.[1];
  return release ? `${REPOSITORY_URL}/releases/tag/v${release}` : null;
}
