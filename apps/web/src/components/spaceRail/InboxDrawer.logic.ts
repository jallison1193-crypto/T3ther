import { coordinatorThreadIdOf } from "@t3tools/client-runtime/coordinator-thread";
import { projectThreadBoardColumn } from "@t3tools/client-runtime/project-thread-board";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { isListedThreadLineage } from "@t3tools/contracts";

import { isBotThreadVisibleInNeedsYou, type BotSettingsLookup } from "~/bots/bots.logic";
import type { ProjectsSidebarThread } from "../sidebar/ProjectsSidebar.logic";

export function needsYouThreads<T extends ProjectsSidebarThread>(
  threads: ReadonlyArray<T>,
  getServerSettings: BotSettingsLookup,
): ReadonlyArray<T> {
  return threads
    .filter((thread) => {
      if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
      if (!isListedThreadLineage(thread.lineage)) return false;
      const settings = getServerSettings(thread.environmentId);
      return (
        coordinatorThreadIdOf(settings, thread.projectId) !== thread.id &&
        projectThreadBoardColumn(thread) === "waiting" &&
        isBotThreadVisibleInNeedsYou(settings, thread.projectId)
      );
    })
    .toSorted(
      (a, b) => (toSortableTimestamp(b.updatedAt) ?? 0) - (toSortableTimestamp(a.updatedAt) ?? 0),
    );
}

export function inboxBadgeLabel(count: number): string | null {
  return count > 9 ? "9+" : count > 0 ? String(count) : null;
}
