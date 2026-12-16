import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { SidebarModeFilter as Mode } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, EllipsisIcon, FolderIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useHiddenThreadKeys } from "~/state/entities";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
} from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ProjectsSidebarThread } from "./ProjectsSidebar.logic";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import { openThreadFolderDialog } from "./threadFolderDialogState";
import { resolveThreadFolderMembers, threadFolders } from "./threadFolders.logic";
import {
  readThreadFolderSource,
  readableThreadFolderSourcesAtom,
  threadFolderHomesAtom,
} from "./threadFoldersState";
import { ThreadNavRow, ThreadFolderMemberControls } from "./ThreadNavRow";

export function ThreadFoldersSidebar<Thread extends ProjectsSidebarThread>({
  threads,
  mode,
  activeThreadKey,
  onSelect,
  excludedKeys,
  renderThread,
  collapsed,
  onToggle,
}: {
  readonly threads: readonly Thread[];
  readonly mode: Mode;
  readonly activeThreadKey: string | null;
  readonly onSelect: (ref: ScopedThreadRef) => void;
  readonly excludedKeys?: ReadonlySet<string>;
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  readonly renderThread?: (thread: Thread, parent: string) => ReactNode;
}) {
  const gt = useGT();
  const homes = useAtomValue(threadFolderHomesAtom);
  const readableSources = useAtomValue(readableThreadFolderSourcesAtom);
  const hiddenKeys = useHiddenThreadKeys();
  const hasMembers = homes.some((home) =>
    Object.values(home.sections).some((folder) => (folder.members?.length ?? 0) > 0),
  );
  const threadsByKey = new Map(
    (hasMembers ? threads : []).map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const folderEntries = homes.flatMap((home) =>
    threadFolders(home.sections).map((folder) => ({ home, folder })),
  );
  const shownKeys = new Set<string>();
  return (
    <SidebarGroup className={renderThread ? "-mx-(--sidebar-content-inset) -my-1" : undefined}>
      <div className="flex items-center justify-between pr-1">
        <span className="px-(--sidebar-row-content-inset) text-xs font-medium text-sidebar-muted-foreground">
          <T>Folders</T>
        </span>
        <SidebarHeaderIconButton
          label={gt`New thread folder`}
          onClick={() => openThreadFolderDialog({ kind: "create" })}
        >
          <PlusIcon />
        </SidebarHeaderIconButton>
      </div>
      {folderEntries.length > 0 ? (
        <SidebarMenu>
          {folderEntries.map(({ home, folder }) => {
            const key = `${home.id}:${folder.id}`;
            const expanded = !collapsed.has(key);
            const members = (folder.members ?? []).filter((ref) => {
              const key = scopedThreadKey(ref);
              if (excludedKeys?.has(key) || shownKeys.has(key)) return false;
              shownKeys.add(key);
              return true;
            });
            const rows = expanded
              ? resolveThreadFolderMembers(members, threadsByKey, readableSources, hiddenKeys, mode)
              : [];
            return (
              <SidebarMenuItem key={key}>
                <div className="flex items-center gap-1 pr-1">
                  <div className="min-w-0 flex-1">
                    <SidebarMenuButton
                      data-sidebar-row={`thread-folder:${key}`}
                      aria-expanded={expanded}
                      onClick={() => onToggle(key)}
                    >
                      <FolderIcon aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                      {homes.length > 1 ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <span className="max-w-[40%] truncate text-xs text-sidebar-muted-foreground" />
                            }
                          >
                            {home.label}
                          </TooltipTrigger>
                          <TooltipPopup>{home.label}</TooltipPopup>
                        </Tooltip>
                      ) : null}
                      <ChevronDownIcon aria-hidden className={cn(!expanded && "-rotate-90")} />
                    </SidebarMenuButton>
                  </div>
                  <Menu>
                    <MenuTrigger
                      aria-label={gt`Folder actions for ${{ name: folder.name }}`}
                      render={<Button variant="ghost" size="icon-xs" />}
                    >
                      <EllipsisIcon />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem
                        onClick={() =>
                          openThreadFolderDialog({
                            kind: "rename",
                            homeId: home.id,
                            sectionId: folder.id,
                            name: folder.name,
                          })
                        }
                      >
                        <T>Rename folder</T>
                      </MenuItem>
                      <MenuItem
                        variant="destructive"
                        onClick={() =>
                          openThreadFolderDialog({
                            kind: "delete",
                            homeId: home.id,
                            sectionId: folder.id,
                            name: folder.name,
                          })
                        }
                      >
                        <T>Delete folder</T>
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                </div>
                {expanded ? (
                  rows.length > 0 ? (
                    <SidebarMenuSub>
                      {rows.map(({ ref, key, thread }) => {
                        if (thread && renderThread)
                          return renderThread(thread, `thread-folder:${home.id}:${folder.id}`);
                        const changeFolder = () =>
                          openThreadFolderDialog({
                            kind: "membership",
                            thread: ref,
                            homeId: home.id,
                          });
                        return thread ? (
                          <ThreadNavRow
                            key={key}
                            thread={thread}
                            nested
                            isActive={activeThreadKey === key}
                            onChangeFolder={changeFolder}
                            onSelect={() => {
                              if (readThreadFolderSource(ref)) onSelect(ref);
                            }}
                          />
                        ) : (
                          <SidebarMenuSubItem key={key}>
                            <ThreadFolderMemberControls onChangeFolder={changeFolder}>
                              <p className="truncate px-2 text-xs text-sidebar-muted-foreground">
                                <T>Thread unavailable</T>
                              </p>
                            </ThreadFolderMemberControls>
                          </SidebarMenuSubItem>
                        );
                      })}
                    </SidebarMenuSub>
                  ) : (
                    <p className="py-1 pl-8 pr-2 text-xs text-sidebar-muted-foreground">
                      <T>No threads to show</T>
                    </p>
                  )
                ) : null}
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      ) : null}
    </SidebarGroup>
  );
}
