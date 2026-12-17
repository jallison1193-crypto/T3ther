import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { ContextMenuSource } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useProjectPin } from "../../hooks/useProjectGroupUpdate";
import { readLocalApi } from "../../localApi";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { ProjectFavicon } from "../ProjectFavicon";
import { SidebarMenuButton } from "../ui/sidebar";
import { SidebarRowMenuButton } from "./SidebarRowMenuButton";

export function PinnedProjectRow({
  group,
  active,
  expanded,
  hasThreads,
  activity,
  onOpen,
  onToggle,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly active: boolean;
  readonly expanded: boolean;
  readonly hasThreads: boolean;
  readonly activity: "working" | "waiting" | null;
  readonly onOpen: () => void;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { canPinProjectGroup, setProjectGroupPinned, setProjectGroupArchived } = useProjectPin();
  const showMenu = async (position: { x: number; y: number }, source: ContextMenuSource) => {
    const api = readLocalApi();
    if (!api) return;
    const organizable = canPinProjectGroup(group);
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          { id: "project-home", label: gt`Open project home`, icon: "folder" },
          ...(organizable
            ? [
                group.pinned
                  ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                  : { id: "pin", label: gt`Pin project`, icon: "pin" },
              ]
            : []),
          { id: "project-settings", label: gt`Project settings`, icon: "settings" },
          ...(organizable
            ? [
                {
                  id: "archive",
                  label: gt({ context: "verb, archives a project" })`Archive`,
                  icon: "archive",
                },
              ]
            : []),
        ],
        position,
        source,
      ),
    );
    if (clicked._tag === "Failure") return;
    switch (clicked.value) {
      case "project-home":
        onOpen();
        void navigate({ to: "/projects/$projectKey", params: { projectKey: group.projectKey } });
        return;
      case "pin":
      case "unpin":
        void setProjectGroupPinned(group, clicked.value === "pin");
        return;
      case "project-settings":
        onOpen();
        void navigate({
          to: "/settings/projects",
          search: { project: group.projectKey, machine: undefined },
        });
        return;
      case "archive":
        void setProjectGroupArchived(group, true);
        return;
    }
  };
  return (
    <div
      className="flex min-w-0 items-center gap-1"
      onContextMenu={(event) => {
        event.preventDefault();
        void showMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
      }}
    >
      <div className="min-w-0 flex-1">
        <SidebarMenuButton
          isActive={active}
          aria-current={active ? "page" : undefined}
          data-sidebar-row={`pinned-project:${group.projectKey}`}
          render={<Link to="/projects/$projectKey" params={{ projectKey: group.projectKey }} />}
          onClick={onOpen}
        >
          <ProjectFavicon project={group} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sidebar-foreground">
            {group.displayName}
          </span>
          {activity ? (
            <span
              role="img"
              aria-label={activity === "waiting" ? gt`Waiting on you` : gt`Working`}
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                activity === "waiting" ? "bg-warning" : "bg-info",
              )}
            />
          ) : null}
        </SidebarMenuButton>
      </div>
      <SidebarRowMenuButton
        size="icon-xs"
        label={gt`Project actions for ${{ name: group.displayName }}`}
        onOpen={(position, source) => void showMenu(position, source)}
      />
      {hasThreads ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? gt`Collapse ${{ name: group.displayName }}`
              : gt`Expand ${{ name: group.displayName }}`
          }
          onClick={onToggle}
          className="relative grid size-7 shrink-0 cursor-pointer place-items-center rounded-(--control-radius) text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon aria-hidden className={cn("size-3.5", !expanded && "-rotate-90")} />
        </button>
      ) : null}
    </div>
  );
}
