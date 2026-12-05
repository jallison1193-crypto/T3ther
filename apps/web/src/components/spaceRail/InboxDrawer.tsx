import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { InboxIcon } from "lucide-react";

import { isElectron } from "~/env";
import type { ProjectFaviconProject } from "../ProjectFavicon";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { ThreadNavRow } from "../sidebar/ThreadNavRow";
import { openThreadFolderDialog } from "../sidebar/threadFolderDialogState";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "../ui/empty";
import { SidebarContent, SidebarGroup, SidebarMenu, useSidebar } from "../ui/sidebar";
import { useInboxThreads } from "./useInboxThreads";

export function InboxDrawer() {
  const threads = useInboxThreads();
  const { activeThreadKey, projectGroups } = useSidebarModeTabs();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const projectByMemberKey = new Map<string, ProjectFaviconProject>();
  for (const group of projectGroups) {
    for (const project of group.memberProjects) {
      if (project.isScratch) continue;
      projectByMemberKey.set(
        scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
        project,
      );
    }
  }

  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarGroup>
        <h2 className="px-(--sidebar-row-content-inset) text-sm font-medium">
          <T>Inbox</T>
        </h2>
      </SidebarGroup>
      <SidebarContent>
        {threads.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyDescription>
                <T>Nothing needs you right now.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <SidebarGroup>
            <SidebarMenu>
              {threads.map((thread) => {
                const ref = scopeThreadRef(thread.environmentId, thread.id);
                const key = scopedThreadKey(ref);
                return (
                  <ThreadNavRow
                    key={key}
                    thread={thread}
                    project={
                      projectByMemberKey.get(
                        scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
                      ) ?? null
                    }
                    isActive={activeThreadKey === key}
                    onSelect={() => {
                      if (isMobile) setOpenMobile(false);
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: { environmentId: thread.environmentId, threadId: thread.id },
                      });
                    }}
                    onChangeFolder={() =>
                      openThreadFolderDialog({ kind: "membership", thread: ref })
                    }
                  />
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarChromeFooter />
    </>
  );
}
