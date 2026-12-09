import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { FolderKanbanIcon, FolderPlusIcon } from "lucide-react";

import { openCommandPalette } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useQuietThreadShells } from "~/state/entities";
import { ProjectFavicon } from "../ProjectFavicon";
import { RelativeTime } from "../RelativeTime";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { buildProjectsSpaceEntries } from "./projectsPage.logic";

function ProjectCardStatus({
  workingCount,
  waitingCount,
}: {
  readonly workingCount: number;
  readonly waitingCount: number;
}) {
  const gt = useGT();
  if (waitingCount === 0 && workingCount === 0) {
    return (
      <span className="truncate text-xs text-muted-foreground">
        <T>No active threads</T>
      </span>
    );
  }
  const waitingLabel =
    waitingCount > 0
      ? gt`${plural(
          { count: waitingCount },
          {
            one: part`${{ count: waitingCount }} waiting on you`,
            other: part`${{ count: waitingCount }} waiting on you`,
          },
        )}`
      : null;
  const workingLabel =
    workingCount > 0
      ? gt`${plural(
          { count: workingCount },
          {
            one: part`${{ count: workingCount }} working`,
            other: part`${{ count: workingCount }} working`,
          },
        )}`
      : null;

  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-foreground/90">
      {waitingLabel ? (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
          <span>{waitingLabel}</span>
        </span>
      ) : null}
      {waitingLabel && workingLabel ? (
        <span aria-hidden="true" className="text-muted-foreground">
          ·
        </span>
      ) : null}
      {workingLabel ? (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-info" />
          <span>{workingLabel}</span>
        </span>
      ) : null}
    </span>
  );
}

export function ProjectsPage() {
  const threads = useQuietThreadShells();
  const { projectGroups, getServerSettings } = useSidebarModeTabs();
  const entries = buildProjectsSpaceEntries({
    projectGroups,
    threads,
    getServerSettings,
  });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="bg-background" />
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <WorkspacePageContainer width="wide" className="min-h-full">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                <T>Projects</T>
              </h1>
              {entries.length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openCommandPalette({ open: "add-project" })}
                >
                  <FolderPlusIcon />
                  <T>Add project</T>
                </Button>
              ) : null}
            </div>

            {entries.length === 0 ? (
              <Empty className="flex-1">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <FolderKanbanIcon />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>No projects yet</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Add a project to open its coordinator chat and track threads together.</T>
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button size="sm" onClick={() => openCommandPalette({ open: "add-project" })}>
                    <FolderPlusIcon />
                    <T>Add project</T>
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {entries.map((entry) => (
                  <Link
                    key={entry.group.projectKey}
                    to="/projects/$projectKey"
                    params={{ projectKey: entry.group.projectKey }}
                    className="group flex min-w-0 flex-col justify-between gap-4 rounded-xl border border-border bg-card p-4 text-left text-card-foreground transition-colors hover:border-foreground/20 hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <ProjectFavicon
                        project={entry.group}
                        fallbackProjects={entry.group.memberProjects.slice(1)}
                        monogramTitle={entry.group.displayName}
                        className="size-7 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-foreground">
                          {entry.group.displayName}
                        </div>
                        {entry.group.remoteEnvironmentLabels.length > 0 ? (
                          <div className="mt-0.5 truncate text-xs text-muted-foreground">
                            {entry.group.remoteEnvironmentLabels.join(", ")}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-1">
                      <ProjectCardStatus
                        workingCount={entry.workingCount}
                        waitingCount={entry.waitingCount}
                      />
                      {entry.lastActivityAt ? (
                        <time
                          dateTime={entry.lastActivityAt}
                          className="shrink-0 text-xs tabular-nums text-muted-foreground"
                        >
                          <RelativeTime timestamp={entry.lastActivityAt} />
                        </time>
                      ) : null}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
