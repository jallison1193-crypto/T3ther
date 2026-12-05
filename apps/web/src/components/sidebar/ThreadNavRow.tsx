import { useGT } from "gt-react";
import { FolderInputIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { ThreadStatusDot } from "../ThreadStatusDot";
import { SidebarMenuButton, SidebarMenuItem, SidebarMenuSubItem } from "../ui/sidebar";
import type { ProjectsSidebarThread } from "./ProjectsSidebar.logic";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

export function ThreadNavRow({
  thread,
  project = null,
  isActive,
  nested = false,
  onChangeFolder,
  onSelect,
}: {
  readonly thread: ProjectsSidebarThread;
  readonly project?: ProjectFaviconProject | null;
  readonly isActive: boolean;
  readonly nested?: boolean;
  readonly onChangeFolder: () => void;
  readonly onSelect: (thread: ProjectsSidebarThread) => void;
}) {
  const button = (
    <SidebarMenuButton
      size={nested ? "sm" : "default"}
      isActive={isActive}
      onClick={() => onSelect(thread)}
    >
      <ThreadStatusDot thread={thread} />
      {project ? <ProjectFavicon project={project} className="size-3.5 shrink-0" /> : null}
      <span className="min-w-0 flex-1 truncate">{thread.title}</span>
    </SidebarMenuButton>
  );
  const Item = nested ? SidebarMenuSubItem : SidebarMenuItem;
  return (
    <Item>
      <ThreadFolderMemberControls onChangeFolder={onChangeFolder}>
        {button}
      </ThreadFolderMemberControls>
    </Item>
  );
}

export function ThreadFolderMemberControls({
  children,
  onChangeFolder,
}: {
  readonly children: ReactNode;
  readonly onChangeFolder: () => void;
}) {
  const gt = useGT();
  return (
    <div className="group/folder-member flex min-w-0 items-center">
      <div className="min-w-0 flex-1">{children}</div>
      <div className="shrink-0 opacity-100 pointer-fine:opacity-0 group-hover/folder-member:opacity-100 group-focus-within/folder-member:opacity-100">
        <SidebarHeaderIconButton label={gt`Change thread folder`} onClick={onChangeFolder}>
          <FolderInputIcon />
        </SidebarHeaderIconButton>
      </div>
    </div>
  );
}
