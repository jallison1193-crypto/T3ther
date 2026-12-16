import { useAtomValue } from "@effect/atom-react";
import { coordinatorThreadIdOf } from "@t3tools/client-runtime/coordinator-thread";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage } from "@t3tools/contracts";
import { useState } from "react";

import type { BotSettingsLookup } from "~/bots/bots.logic";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { creatingCoordinatorKeysAtom } from "../projectHome/coordinatorCreationState";
import {
  pinnedSidebarProjects,
  sidebarProjectActivity,
  sidebarProjectMemberKey,
  sortSidebarRecents,
} from "./pinnedProjects.logic";
import { readableThreadFolderSourcesAtom, threadFolderHomesAtom } from "./threadFoldersState";

function keyOf(thread: EnvironmentThreadShell) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function useSidebarSections(input: {
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly allThreads: readonly EnvironmentThreadShell[];
  readonly modeThreads: readonly EnvironmentThreadShell[];
  readonly getServerSettings: BotSettingsLookup;
}) {
  const homes = useAtomValue(threadFolderHomesAtom);
  const readableSources = useAtomValue(readableThreadFolderSourcesAtom);
  const creatingCoordinatorKeys = useAtomValue(creatingCoordinatorKeysAtom);
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(() => new Set());
  const { projectGroups, allThreads, modeThreads, getServerSettings } = input;
  const byKey = new Map(allThreads.map((thread) => [keyOf(thread), thread]));
  const pinned = pinnedSidebarProjects(projectGroups, getServerSettings, (ref) =>
    byKey.get(scopedThreadKey(ref)),
  );
  const pinnedByMemberKey = new Map(
    pinned.flatMap((group) =>
      group.memberProjects.map(
        (member) =>
          [
            sidebarProjectMemberKey({ environmentId: member.environmentId, projectId: member.id }),
            group.projectKey,
          ] as const,
      ),
    ),
  );
  const projectThreads = new Map<string, EnvironmentThreadShell[]>();
  const excludedFolderKeys = new Set<string>();
  const folderCandidates = new Set<string>();
  const ungrouped: EnvironmentThreadShell[] = [];
  for (const thread of modeThreads) {
    const key = keyOf(thread);
    const coordinator =
      creatingCoordinatorKeys.has(key) ||
      coordinatorThreadIdOf(getServerSettings(thread.environmentId), thread.projectId) ===
        thread.id;
    const projectKey = pinnedByMemberKey.get(sidebarProjectMemberKey(thread));
    if (coordinator || projectKey !== undefined || thread.pinnedAt != null)
      excludedFolderKeys.add(key);
    if (coordinator) continue;
    if (projectKey === undefined) {
      ungrouped.push(thread);
      if (thread.pinnedAt == null) folderCandidates.add(key);
    } else {
      const bucket = projectThreads.get(projectKey);
      if (bucket) bucket.push(thread);
      else projectThreads.set(projectKey, [thread]);
    }
  }
  const folderKeys = new Set<string>();
  const visibleFolderKeys = new Set<string>();
  for (const home of homes) {
    for (const [id, folder] of Object.entries(home.sections)) {
      const expanded = !collapsedFolders.has(home.id + ":" + id);
      for (const ref of folder.members ?? []) {
        const key = scopedThreadKey(ref);
        if (
          readableSources.has(ref.environmentId) &&
          folderCandidates.has(key) &&
          !folderKeys.has(key)
        ) {
          folderKeys.add(key);
          if (expanded) visibleFolderKeys.add(key);
        }
      }
    }
  }
  const pinnedProjects = pinned.map((group) => {
    const threads = sortSidebarRecents(projectThreads.get(group.projectKey) ?? []);
    const coordinators = group.memberProjects.flatMap((member) => {
      const id = coordinatorThreadIdOf(getServerSettings(member.environmentId), member.id);
      const thread =
        id === null
          ? undefined
          : byKey.get(scopedThreadKey(scopeThreadRef(member.environmentId, id)));
      return thread && thread.archivedAt === null && thread.deletedAt === null ? [thread] : [];
    });
    return {
      group,
      threads,
      coordinators,
      activity: sidebarProjectActivity([...coordinators, ...threads]),
    };
  });

  return {
    pinnedProjects,
    excludedFolderKeys,
    folderThreads: ungrouped.filter((thread) => folderKeys.has(keyOf(thread))),
    remainingThreads: ungrouped.filter((thread) => !folderKeys.has(keyOf(thread))),
    visibleFolderThreads: [...visibleFolderKeys].flatMap((key) => byKey.get(key) ?? []),
    collapsedFolders,
    toggleFolder: (key: string) =>
      setCollapsedFolders((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  };
}

export function isSidebarListThread(thread: EnvironmentThreadShell) {
  return (
    thread.archivedAt === null && thread.deletedAt === null && isListedThreadLineage(thread.lineage)
  );
}
