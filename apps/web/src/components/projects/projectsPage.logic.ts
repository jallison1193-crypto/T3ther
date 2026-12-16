import { groupProjectBoardThreadsForMembers } from "@t3tools/client-runtime/project-thread-board";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { isListedThreadLineage } from "@t3tools/contracts";

import { isBotProjectGroup, type BotSettingsLookup } from "~/bots/bots.logic";
import type {
  ProjectsSidebarGroupInput,
  ProjectsSidebarGroupMember,
  ProjectsSidebarThread,
} from "../sidebar/ProjectsSidebar.logic";

export interface ProjectsSpaceGroupMember extends ProjectsSidebarGroupMember {
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface ProjectsSpaceGroupInput extends ProjectsSidebarGroupInput {
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly memberProjects: ReadonlyArray<ProjectsSpaceGroupMember>;
}

export interface ProjectsSpaceEntry<TGroup extends ProjectsSpaceGroupInput> {
  readonly group: TGroup;
  readonly lastActivityAt: string | null;
  readonly workingCount: number;
  readonly waitingCount: number;
}

export function isProjectsRoute(pathname: string): boolean {
  return pathname === "/projects" || pathname === "/projects/";
}

function isScratchProjectGroup(group: ProjectsSpaceGroupInput): boolean {
  return (
    group.isScratch === true ||
    (group.memberProjects.length > 0 &&
      group.memberProjects.every((member) => member.isScratch === true))
  );
}

function pickNewerTimestamp(
  current: { readonly iso: string | null; readonly ms: number },
  candidate: string | null | undefined,
): { readonly iso: string | null; readonly ms: number } {
  if (!candidate) return current;
  const ms = toSortableTimestamp(candidate);
  if (ms === null) return current;
  if (current.iso === null || ms > current.ms) {
    return { iso: candidate, ms };
  }
  return current;
}

export function buildProjectsSpaceEntries<
  TGroup extends ProjectsSpaceGroupInput,
  TThread extends ProjectsSidebarThread,
>(input: {
  readonly projectGroups: ReadonlyArray<TGroup>;
  readonly threads: ReadonlyArray<TThread>;
  readonly getServerSettings: BotSettingsLookup;
  /** Lists archived projects instead of open ones. */
  readonly archived?: boolean;
}): ReadonlyArray<ProjectsSpaceEntry<TGroup>> {
  const listedThreadsByMember = new Map<string, TThread[]>();
  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    if (!isListedThreadLineage(thread.lineage)) continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    const bucket = listedThreadsByMember.get(key);
    if (bucket) bucket.push(thread);
    else listedThreadsByMember.set(key, [thread]);
  }

  const entries: Array<ProjectsSpaceEntry<TGroup> & { readonly sortMs: number }> = [];
  for (const group of input.projectGroups) {
    if ((group.archived === true) !== (input.archived === true)) continue;
    if (isScratchProjectGroup(group)) continue;
    if (isBotProjectGroup(group, input.getServerSettings)) continue;

    const columns = groupProjectBoardThreadsForMembers(
      input.threads,
      group.memberProjects,
      input.getServerSettings,
    );

    let latest: { readonly iso: string | null; readonly ms: number } = { iso: null, ms: -1 };
    latest = pickNewerTimestamp(latest, group.updatedAt ?? group.createdAt);
    for (const member of group.memberProjects) {
      latest = pickNewerTimestamp(latest, member.updatedAt ?? member.createdAt);
      const memberThreads = listedThreadsByMember.get(`${member.environmentId}:${member.id}`);
      if (!memberThreads) continue;
      for (const thread of memberThreads) {
        latest = pickNewerTimestamp(latest, thread.updatedAt);
      }
    }

    entries.push({
      group,
      lastActivityAt: latest.iso,
      workingCount: columns.working.length,
      waitingCount: columns.waiting.length,
      sortMs: latest.ms,
    });
  }

  entries.sort((left, right) => {
    if (right.sortMs !== left.sortMs) return right.sortMs - left.sortMs;
    return left.group.displayName.localeCompare(right.group.displayName);
  });

  return entries.map(({ group, lastActivityAt, workingCount, waitingCount }) => ({
    group,
    lastActivityAt,
    workingCount,
    waitingCount,
  }));
}
