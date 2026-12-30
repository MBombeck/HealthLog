"use client";

import { Gift, Trophy } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { showInformationalToast } from "@/lib/toast/priority";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { useAchievementsQuery } from "@/lib/queries/use-achievements-query";
import { getRecordScope } from "@/lib/query-keys/record-scope";

const STORAGE_KEY_PREFIX = "healthlog-achievements-seen";

interface AchievementUnlockNotifierProps {
  userId: string;
}

function parseStoredIds(raw: string | null): Set<string> {
  if (!raw) return new Set();

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((item): item is string => typeof item === "string"),
    );
  } catch {
    return new Set();
  }
}

function readSeenIds(storageKey: string): {
  seenIds: Set<string>;
  hasSnapshot: boolean;
} {
  try {
    const raw = localStorage.getItem(storageKey);
    return {
      seenIds: parseStoredIds(raw),
      hasSnapshot: raw !== null,
    };
  } catch {
    return {
      seenIds: new Set<string>(),
      hasSnapshot: true,
    };
  }
}

function writeSeenIds(storageKey: string, seenIds: Set<string>) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(Array.from(seenIds)));
  } catch {
    // Ignore storage failures (privacy mode / quota) and keep notifier in-memory.
  }
}

export function AchievementUnlockNotifier({
  userId,
}: AchievementUnlockNotifierProps) {
  const { t } = useTranslations();
  const { user } = useAuth();

  // v1.18.0 — the achievements module gate. When the account has the
  // module turned off the notifier goes inert: the polling query never
  // fires and no unlock toast can surface. Default-on: an absent key reads
  // as enabled, so the notifier only stands down on an explicit `false`.
  const achievementsEnabled = user?.modules?.achievements !== false;

  // What has been seen belongs to the person and the record they read it on:
  // an achievement has one id on every account, so a switch into another
  // record would announce that record's old unlocks and mark them seen here.
  const recordScope = getRecordScope();
  const storageKey = useMemo(
    () =>
      [STORAGE_KEY_PREFIX, userId, ...(recordScope ? [recordScope] : [])].join(
        ":",
      ),
    [userId, recordScope],
  );
  const seenIdsRef = useRef<Set<string>>(new Set());
  const localStateReadyRef = useRef(false);
  const hasSnapshotRef = useRef(false);

  // v1.4.34 — the notifier and `<RecentAchievementsCard>`
  // both ride the shared `["gamification", "achievements"]` cache cell.
  // Before, the notifier carried a per-user discriminator on its key,
  // which made TanStack treat it as a fresh cell and fire a second
  // network call alongside the dashboard tile. The shared hook owns the
  // refetch cadence; the notifier supplies the polling interval so
  // long-open tabs still surface new unlocks without forcing the card
  // to re-render on the same cadence.
  const { data } = useAchievementsQuery({
    enabled: !!user && achievementsEnabled,
    // 5 min: every in-app write already invalidates the achievements cell
    // (the `*DependentKeys` bundles all carry it), so this poll exists ONLY
    // to surface an unlock earned by out-of-band ingest (an iOS batch, a
    // Withings sync). A toast for those arriving up to five minutes later is
    // an honest trade against an app-global 2-minute poll.
    refetchInterval: 5 * 60 * 1000,
  });

  useEffect(() => {
    const state = readSeenIds(storageKey);
    seenIdsRef.current = state.seenIds;
    hasSnapshotRef.current = state.hasSnapshot;
    localStateReadyRef.current = true;
  }, [storageKey]);

  useEffect(() => {
    if (!localStateReadyRef.current || !data) return;

    const unlocked = data.achievements.filter(
      (achievement) => achievement.unlocked,
    );
    const unlockedIds = unlocked.map((achievement) => achievement.id);

    if (!hasSnapshotRef.current) {
      seenIdsRef.current = new Set(unlockedIds);
      writeSeenIds(storageKey, seenIdsRef.current);
      hasSnapshotRef.current = true;
      return;
    }

    const newlyUnlocked = unlocked.filter(
      (achievement) => !seenIdsRef.current.has(achievement.id),
    );

    if (newlyUnlocked.length === 0) {
      return;
    }

    for (const achievement of newlyUnlocked) {
      // Informational and unasked-for: it waits while a save's Undo / Edit
      // toast is open rather than covering it (`showInformationalToast`).
      // v1.4.18 — hidden Easter-eggs get a celebration toast that
      // names them "hidden". The real title/description are revealed
      // *only* on the unlock toast (and afterwards on the unlocked
      // card) so the surprise lands.
      if (achievement.isHidden) {
        const title = t("achievements.hiddenUnlockToast.title");
        const description = `${t(achievement.titleKey)}: ${t(achievement.descriptionKey)}`;
        showInformationalToast(() =>
          toast(title, {
            description,
            icon: <Gift className="size-4" />,
            duration: 8000,
          }),
        );
      } else {
        const title = t(achievement.titleKey);
        const description = t(achievement.descriptionKey);
        showInformationalToast(() =>
          toast(title, {
            description,
            icon: <Trophy className="size-4" />,
          }),
        );
      }
      seenIdsRef.current.add(achievement.id);
    }

    writeSeenIds(storageKey, seenIdsRef.current);
  }, [data, storageKey, t]);

  return null;
}
