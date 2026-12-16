import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FolderPlusIcon, SearchIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";

import { deriveBotSidebarEntries, filterNonBotThreads } from "~/bots/bots.logic";
import { openCommandPalette } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useStartGeneralScratchThread } from "~/hooks/useScratchProject";
import { useQuietThreadShells } from "~/state/entities";
import type { ProjectFaviconProject } from "../ProjectFavicon";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuSub,
  useSidebar,
} from "../ui/sidebar";
import {
  readExpandedProjectKeys,
  toggleExpandedProjectKey,
  writeExpandedProjectKeys,
  type ProjectsSidebarThread,
} from "./ProjectsSidebar.logic";
import { BotsSidebarSection } from "./BotsSidebarSection";
import { SidebarChromeFooter, SidebarChromeHeader } from "./SidebarChrome";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import { openThreadFolderDialog } from "./threadFolderDialogState";
import { ThreadNavRow } from "./ThreadNavRow";
import { ThreadFoldersSidebar } from "./ThreadFoldersSidebar";
import { useSidebarModeTabs } from "./useSidebarModeTabs";
import { PinnedProjectRow } from "./PinnedProjectRow";
import { sortSidebarRecents } from "./pinnedProjects.logic";
import { filterThreadSidebarThreads } from "./sidebarMode.logic";
import { isSidebarListThread, useSidebarSections } from "./useSidebarSections";

function SidebarSectionHeading({ label }: { readonly label: string }) {
  return (
    <div className="px-(--sidebar-row-content-inset) pb-1 text-xs font-medium text-sidebar-muted-foreground">
      {label}
    </div>
  );
}

export function ProjectsSidebar() {
  const gt = useGT();
  const navigate = useNavigate();
  const startGeneralScratchThread = useStartGeneralScratchThread();
  const { isMobile, setOpenMobile } = useSidebar();
  const threads = useQuietThreadShells();
  const {
    activeProjectKey,
    activeThreadKey,
    activeThreadProject,
    effectiveModeFilter,
    getServerSettings,
    projectGroups,
  } = useSidebarModeTabs();

  const [expandedByProjectKey, setExpandedByProjectKey] = useState<Record<string, boolean>>(() =>
    readExpandedProjectKeys(),
  );

  const botEntries = deriveBotSidebarEntries({
    projectGroups,
    threads,
    getServerSettings,
  });
  const nonBotThreads = filterNonBotThreads(threads, getServerSettings);
  const sections = useSidebarSections({
    projectGroups,
    allThreads: threads,
    modeThreads: filterThreadSidebarThreads(
      nonBotThreads.filter(isSidebarListThread),
      effectiveModeFilter,
    ),
    getServerSettings,
  });
  const pinnedThreads = sections.remainingThreads.filter((thread) => thread.pinnedAt != null);
  const recents = sortSidebarRecents(
    sections.remainingThreads.filter((thread) => thread.pinnedAt == null),
  );

  const projectByMemberKey = new Map<string, ProjectFaviconProject>();
  for (const group of projectGroups) {
    if (group.isScratch) continue;
    for (const member of group.memberProjects) {
      if (member.isScratch) continue;
      projectByMemberKey.set(
        scopedProjectKey(scopeProjectRef(member.environmentId, member.id)),
        member,
      );
    }
  }
  const projectForThread = (thread: ProjectsSidebarThread) =>
    projectByMemberKey.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    ) ?? null;

  const openScopedThread = (ref: ScopedThreadRef) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ref.environmentId, threadId: ref.threadId },
    });
  };
  const openThread = (thread: ProjectsSidebarThread) =>
    openScopedThread(scopeThreadRef(thread.environmentId, thread.id));
  const changeFolder = (thread: ProjectsSidebarThread) =>
    openThreadFolderDialog({
      kind: "membership",
      thread: scopeThreadRef(thread.environmentId, thread.id),
    });

  const openProject = (projectKey: string) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey },
    });
  };

  const toggleProject = (projectKey: string) => {
    setExpandedByProjectKey((current) => {
      const next = toggleExpandedProjectKey(current, projectKey);
      writeExpandedProjectKeys(next);
      return next;
    });
  };

  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarGroup>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => openCommandPalette()}
            className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
            <T>Search</T>
          </button>
          <SidebarHeaderIconButton
            label={gt`Add project`}
            onClick={() => openCommandPalette({ open: "add-project" })}
          >
            <FolderPlusIcon />
          </SidebarHeaderIconButton>
          <SidebarHeaderIconButton
            label={gt`New thread`}
            onClick={(event) => {
              if (isMobile) setOpenMobile(false);
              const environmentId =
                activeThreadProject?.environmentId ??
                projectGroups.find((group) => group.projectKey === activeProjectKey)
                  ?.environmentId ??
                null;
              if (event.shiftKey || !startGeneralScratchThread(environmentId)) {
                openCommandPalette({ open: "new-thread-in" });
              }
            }}
          >
            <SquarePenIcon />
          </SidebarHeaderIconButton>
        </div>
      </SidebarGroup>
      <SidebarContent>
        {effectiveModeFilter === "bots" ? (
          <BotsSidebarSection
            bots={botEntries}
            expandedByProjectKey={expandedByProjectKey}
            activeProjectKey={activeProjectKey}
            activeThreadKey={activeThreadKey}
            onToggleBot={toggleProject}
            onOpenBot={openProject}
            onOpenThread={openThread}
          />
        ) : (
          <>
            {sections.pinnedProjects.length + pinnedThreads.length > 0 ? (
              <SidebarGroup>
                <SidebarSectionHeading label={gt`Pinned`} />
                <SidebarMenu>
                  {sections.pinnedProjects.map((entry) => {
                    const expanded = expandedByProjectKey[entry.group.projectKey] === true;
                    return (
                      <SidebarMenuItem key={entry.group.projectKey}>
                        <PinnedProjectRow
                          group={entry.group}
                          active={
                            activeProjectKey === entry.group.projectKey ||
                            entry.coordinators.some(
                              (thread) =>
                                activeThreadKey ===
                                scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                            )
                          }
                          expanded={expanded}
                          hasThreads={entry.threads.length > 0}
                          activity={entry.activity}
                          onOpen={() => {
                            if (isMobile) setOpenMobile(false);
                          }}
                          onToggle={() => toggleProject(entry.group.projectKey)}
                        />
                        {expanded ? (
                          <SidebarMenuSub>
                            {entry.threads.map((thread) => {
                              const key = scopedThreadKey(
                                scopeThreadRef(thread.environmentId, thread.id),
                              );
                              return (
                                <ThreadNavRow
                                  key={key}
                                  thread={thread}
                                  nested
                                  isActive={activeThreadKey === key}
                                  onSelect={openThread}
                                  onChangeFolder={() => changeFolder(thread)}
                                />
                              );
                            })}
                          </SidebarMenuSub>
                        ) : null}
                      </SidebarMenuItem>
                    );
                  })}
                  {pinnedThreads.map((thread) => {
                    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
                    return (
                      <ThreadNavRow
                        key={key}
                        thread={thread}
                        project={projectForThread(thread)}
                        isActive={activeThreadKey === key}
                        onSelect={openThread}
                        onChangeFolder={() => changeFolder(thread)}
                      />
                    );
                  })}
                </SidebarMenu>
              </SidebarGroup>
            ) : null}
            <ThreadFoldersSidebar
              threads={sections.folderThreads}
              mode={effectiveModeFilter}
              activeThreadKey={activeThreadKey}
              onSelect={openScopedThread}
              excludedKeys={sections.excludedFolderKeys}
              collapsed={sections.collapsedFolders}
              onToggle={sections.toggleFolder}
            />
            {recents.length > 0 ? (
              <SidebarGroup>
                <SidebarSectionHeading label={gt`Recents`} />
                <SidebarMenu>
                  {recents.map((thread) => {
                    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
                    return (
                      <ThreadNavRow
                        key={key}
                        thread={thread}
                        project={projectForThread(thread)}
                        isActive={activeThreadKey === key}
                        onSelect={openThread}
                        onChangeFolder={() => changeFolder(thread)}
                      />
                    );
                  })}
                </SidebarMenu>
              </SidebarGroup>
            ) : null}
          </>
        )}
      </SidebarContent>
      <SidebarChromeFooter />
    </>
  );
}
