import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronRightIcon,
  FolderKanbanIcon,
  FolderPlusIcon,
  PinIcon,
  PinOffIcon,
} from "lucide-react";

import { openCommandPalette } from "~/commandPaletteBus";
import { isElectron } from "~/env";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { useQuietThreadShells } from "~/state/entities";
import { ProjectFavicon } from "../ProjectFavicon";
import { RelativeTime } from "../RelativeTime";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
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
import { pinnedSidebarProjects } from "../sidebar/pinnedProjects.logic";
import { buildProjectsSpaceEntries, type ProjectsSpaceEntry } from "./projectsPage.logic";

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
  const gt = useGT();
  const threads = useQuietThreadShells();
  const { canPinProjectGroup, setProjectGroupPinned, setProjectGroupArchived } = useProjectPin();
  const { projectGroups, getServerSettings } = useSidebarModeTabs();
  const entries = buildProjectsSpaceEntries({
    projectGroups,
    threads,
    getServerSettings,
  });
  const archivedEntries = buildProjectsSpaceEntries({
    projectGroups,
    threads,
    getServerSettings,
    archived: true,
  });

  const threadsByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const pinnedKeys = new Set(
    pinnedSidebarProjects(projectGroups, getServerSettings, (ref) =>
      threadsByKey.get(scopedThreadKey(ref)),
    ).map((group) => group.projectKey),
  );
  const pinned = entries.filter((entry) => pinnedKeys.has(entry.group.projectKey));
  const other = entries.filter((entry) => !pinnedKeys.has(entry.group.projectKey));
  const groups = [
    { label: gt`Pinned`, entries: pinned, pinned: true },
    { label: pinned.length > 0 ? gt`Other projects` : null, entries: other, pinned: false },
  ];

  return (
    <SidebarInset className="h-(--app-height) min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="bg-background" />
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <WorkspacePageContainer width="wide" className="min-h-full">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                <T>Projects</T>
              </h1>
              {entries.length > 0 || archivedEntries.length > 0 ? (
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

            {entries.length === 0 && archivedEntries.length === 0 ? (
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
              <div className="flex flex-col gap-7">
                {groups
                  .filter((group) => group.entries.length > 0)
                  .map((group) => (
                    <section key={String(group.pinned)} className="space-y-2.5">
                      {group.label ? (
                        <h2 className="text-sm font-medium text-muted-foreground">{group.label}</h2>
                      ) : null}
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {group.entries.map((entry) => (
                          <ProjectCard
                            key={entry.group.projectKey}
                            entry={entry}
                            pinned={group.pinned}
                            onTogglePin={
                              canPinProjectGroup(entry.group)
                                ? () => setProjectGroupPinned(entry.group, !group.pinned)
                                : undefined
                            }
                            onToggleArchive={
                              canPinProjectGroup(entry.group)
                                ? () => setProjectGroupArchived(entry.group, true)
                                : undefined
                            }
                          />
                        ))}
                      </div>
                    </section>
                  ))}
                {archivedEntries.length > 0 ? (
                  <Collapsible>
                    <CollapsibleTrigger className="group flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
                      <ChevronRightIcon className="size-3.5 transition-transform group-data-panel-open:rotate-90 motion-reduce:transition-none" />
                      <span>{gt`Archived`}</span>
                      <span className="tabular-nums">{archivedEntries.length}</span>
                    </CollapsibleTrigger>
                    <CollapsiblePanel animate={false}>
                      <div className="grid grid-cols-1 gap-3 pt-2.5 sm:grid-cols-2">
                        {archivedEntries.map((entry) => (
                          <ProjectCard
                            key={entry.group.projectKey}
                            entry={entry}
                            pinned={false}
                            archived
                            onToggleArchive={
                              canPinProjectGroup(entry.group)
                                ? () => setProjectGroupArchived(entry.group, false)
                                : undefined
                            }
                          />
                        ))}
                      </div>
                    </CollapsiblePanel>
                  </Collapsible>
                ) : null}
              </div>
            )}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

function ProjectCard({
  entry,
  pinned,
  archived = false,
  onTogglePin,
  onToggleArchive,
}: {
  readonly entry: ProjectsSpaceEntry<SidebarProjectSnapshot>;
  readonly pinned: boolean;
  readonly archived?: boolean;
  readonly onTogglePin?: (() => Promise<void>) | undefined;
  readonly onToggleArchive: (() => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const archiveLabel = archived
    ? gt`Unarchive ${{ project: entry.group.displayName }}`
    : gt`Archive ${{ project: entry.group.displayName }}`;
  const pinLabel = pinned
    ? gt`Unpin ${{ project: entry.group.displayName }}`
    : gt`Pin ${{ project: entry.group.displayName }}`;
  return (
    <div className="relative min-w-0">
      <Link
        to="/projects/$projectKey"
        params={{ projectKey: entry.group.projectKey }}
        className="flex h-full min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-3.5 text-left text-card-foreground transition-colors hover:border-foreground/20 hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ProjectFavicon
          project={entry.group}
          fallbackProjects={entry.group.memberProjects.slice(1)}
          monogramTitle={entry.group.displayName}
          className="size-7 shrink-0"
        />
        <div className="min-w-0 flex-1 space-y-1 pr-16">
          <div className="truncate text-sm font-medium text-foreground">
            {entry.group.displayName}
          </div>
          {entry.group.remoteEnvironmentLabels.length > 0 ? (
            <div className="truncate text-xs text-muted-foreground">
              {entry.group.remoteEnvironmentLabels.join(", ")}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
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
        </div>
      </Link>
      {onTogglePin || onToggleArchive ? (
        <div className="absolute right-2.5 top-2.5 flex items-center gap-0.5">
          {onTogglePin ? (
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={pinLabel}
              title={pinLabel}
              onClick={() => void onTogglePin()}
            >
              {pinned ? <PinOffIcon /> : <PinIcon />}
            </Button>
          ) : null}
          {onToggleArchive ? (
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={archiveLabel}
              title={archiveLabel}
              onClick={() => void onToggleArchive()}
            >
              {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
