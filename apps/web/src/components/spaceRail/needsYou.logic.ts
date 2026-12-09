import { coordinatorThreadIdOf } from "@t3tools/client-runtime/coordinator-thread";
import { projectThreadBoardColumn } from "@t3tools/client-runtime/project-thread-board";
import { threadModeOf } from "@t3tools/client-runtime/state/thread-mode";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { isBotProject, isListedThreadLineage } from "@t3tools/contracts";

import { isBotThreadVisibleInNeedsYou, type BotSettingsLookup } from "~/bots/bots.logic";
import type { ProjectsSidebarThread } from "../sidebar/ProjectsSidebar.logic";

export type WaitingDotSpace = "code" | "work" | "bots";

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

export function waitingSpacesForNeedsYou<T extends ProjectsSidebarThread>(
  threads: ReadonlyArray<T>,
  getServerSettings: BotSettingsLookup,
): ReadonlySet<WaitingDotSpace> {
  const waiting = new Set<WaitingDotSpace>();
  for (const thread of needsYouThreads(threads, getServerSettings)) {
    const space: WaitingDotSpace = isBotProject(
      getServerSettings(thread.environmentId),
      thread.projectId,
    )
      ? "bots"
      : threadModeOf(thread);
    waiting.add(space);
    if (waiting.size === 3) break;
  }
  return waiting;
}
