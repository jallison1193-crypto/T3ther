import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FolderKanbanIcon, FolderPlusIcon } from "lucide-react";

import { openCommandPalette } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useQuietThreadShells } from "~/state/entities";
import { ProjectFavicon } from "../ProjectFavicon";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "../ui/empty";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";
import { buildProjectsSpaceEntries } from "./projectsPage.logic";

export function ProjectsDrawer() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const threads = useQuietThreadShells();
  const { activeProjectKey, projectGroups, getServerSettings } = useSidebarModeTabs();
  const entries = buildProjectsSpaceEntries({
    projectGroups,
    threads,
    getServerSettings,
  });

  const openProject = (projectKey: string) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/projects/$projectKey",
      params: { projectKey },
    });
  };

  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarGroup>
        <div className="flex items-center justify-between gap-2 pl-(--sidebar-row-content-inset) pr-1">
          <h2 className="text-sm font-medium">
            <T>Projects</T>
          </h2>
          <SidebarHeaderIconButton
            label={gt`Add project`}
            onClick={() => openCommandPalette({ open: "add-project" })}
          >
            <FolderPlusIcon />
          </SidebarHeaderIconButton>
        </div>
      </SidebarGroup>
      <SidebarContent>
        {entries.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FolderKanbanIcon />
              </EmptyMedia>
              <EmptyDescription>
                <T>No projects yet</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <SidebarGroup>
            <SidebarMenu>
              {entries.map((entry) => (
                <SidebarMenuItem key={entry.group.projectKey}>
                  <SidebarMenuButton
                    isActive={activeProjectKey === entry.group.projectKey}
                    onClick={() => openProject(entry.group.projectKey)}
                  >
                    <ProjectFavicon
                      project={entry.group}
                      fallbackProjects={entry.group.memberProjects.slice(1)}
                      monogramTitle={entry.group.displayName}
                      className="size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate">{entry.group.displayName}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarChromeFooter />
    </>
  );
}
