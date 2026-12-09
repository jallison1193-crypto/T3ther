import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { SidebarMenuButton } from "../ui/sidebar";

export function PinnedProjectRow({
  group,
  active,
  expanded,
  hasThreads,
  activity,
  onOpen,
  onToggle,
}: {
  readonly group: ProjectFaviconProject & { projectKey: string; displayName: string };
  readonly active: boolean;
  readonly expanded: boolean;
  readonly hasThreads: boolean;
  readonly activity: "working" | "waiting" | null;
  readonly onOpen: () => void;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 items-center gap-1">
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
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-(--control-radius) text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon aria-hidden className={cn("size-3.5", !expanded && "-rotate-90")} />
        </button>
      ) : null}
    </div>
  );
}
