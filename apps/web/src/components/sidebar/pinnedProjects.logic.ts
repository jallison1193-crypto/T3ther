import { coordinatorThreadIdOf } from "@t3tools/client-runtime/coordinator-thread";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectThreadBoardColumn } from "@t3tools/client-runtime/project-thread-board";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { isBotProjectGroup, type BotSettingsLookup } from "~/bots/bots.logic";
import type { ProjectsSidebarGroupInput, ProjectsSidebarThread } from "./ProjectsSidebar.logic";

export function sidebarProjectMemberKey(member: {
  environmentId: ProjectsSidebarThread["environmentId"];
  projectId: ProjectsSidebarThread["projectId"];
}) {
  return `${member.environmentId}:${member.projectId}`;
}

export function legacyPinnedCoordinatorRefs(
  members: ProjectsSidebarGroupInput["memberProjects"],
  getSettings: BotSettingsLookup,
  readThread: (
    ref: ScopedThreadRef,
  ) => Pick<ProjectsSidebarThread, "pinnedAt" | "deletedAt"> | null | undefined,
) {
  return members.flatMap((member) => {
    const coordinatorId = coordinatorThreadIdOf(getSettings(member.environmentId), member.id);
    if (coordinatorId === null) return [];
    const ref = scopeThreadRef(member.environmentId, coordinatorId);
    const thread = readThread(ref);
    return thread?.pinnedAt != null && thread.deletedAt === null ? [ref] : [];
  });
}

export function pinnedSidebarProjects<T extends ProjectsSidebarGroupInput & { pinned: boolean }>(
  groups: readonly T[],
  getSettings: BotSettingsLookup,
  readThread: Parameters<typeof legacyPinnedCoordinatorRefs>[2],
) {
  return groups.filter(
    (group) =>
      !group.archived &&
      !group.isScratch &&
      !isBotProjectGroup(group, getSettings) &&
      (group.pinned ||
        legacyPinnedCoordinatorRefs(group.memberProjects, getSettings, readThread).length > 0),
  );
}

export function sidebarProjectActivity(
  threads: readonly ProjectsSidebarThread[],
): "waiting" | "working" | null {
  let working = false;
  for (const thread of threads) {
    const status = projectThreadBoardColumn(thread);
    if (status === "waiting") return "waiting";
    if (status === "working") working = true;
  }
  return working ? "working" : null;
}

export function sortSidebarRecents<T extends Pick<ProjectsSidebarThread, "updatedAt">>(
  threads: readonly T[],
) {
  return threads.toSorted(
    (a, b) => (toSortableTimestamp(b.updatedAt) ?? 0) - (toSortableTimestamp(a.updatedAt) ?? 0),
  );
}
