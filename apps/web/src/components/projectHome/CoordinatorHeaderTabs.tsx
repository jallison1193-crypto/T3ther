import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { coordinatorThreadIdOf } from "@t3tools/client-runtime/coordinator-thread";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { SettingsIcon } from "lucide-react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { sinceAwayDigestCount } from "./sinceAwayDigest.logic";
import { useProjectThreadBoard } from "./useProjectThreadBoard";

export function useIsProjectCoordinator(
  environmentId: EnvironmentId,
  projectId: ProjectId | null | undefined,
  threadId: ThreadId,
): boolean {
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  return coordinatorThreadIdOf(serverSettings, projectId) === threadId;
}

export type ProjectView = "conversation" | "threads" | "library";

export function ProjectViewTabs({
  projectKey,
  active,
  fullWidth = false,
}: {
  readonly projectKey: string;
  readonly active: ProjectView;
  readonly fullWidth?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { openCount, digest } = useProjectThreadBoard(projectKey);
  const hasDigestActivity = sinceAwayDigestCount(digest) > 0;
  const open = (view: ProjectView) => {
    if (view === active) return;
    if (view === "threads") {
      void navigate({ to: "/projects/$projectKey/threads", params: { projectKey } });
    } else if (view === "library") {
      void navigate({ to: "/projects/$projectKey/library", params: { projectKey } });
    } else {
      void navigate({ to: "/projects/$projectKey", params: { projectKey } });
    }
  };
  const toggleClassName = fullWidth ? "flex-1 basis-0" : undefined;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]",
        fullWidth && "w-full min-w-0",
      )}
    >
      <ToggleGroup
        aria-label={gt`Project view`}
        variant="segmented"
        size="segmented"
        className={fullWidth ? "min-w-0 flex-1" : undefined}
        value={[active]}
        onValueChange={(next) => {
          const view = next.find((value): value is ProjectView => value !== active);
          if (view) open(view);
        }}
      >
        <Toggle value="conversation" className={toggleClassName}>
          <T>Conversation</T>
        </Toggle>
        <Toggle value="threads" className={toggleClassName}>
          <T>Threads</T>
          {openCount > 0 ? (
            <span className="text-muted-foreground tabular-nums">{openCount}</span>
          ) : null}
          {hasDigestActivity ? (
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                digest.needsYou.length > 0
                  ? "bg-warning"
                  : digest.failed.length > 0
                    ? "bg-error"
                    : "bg-success",
              )}
            >
              <span className="sr-only">
                <T>New activity</T>
              </span>
            </span>
          ) : null}
        </Toggle>
        <Toggle value="library" className={toggleClassName}>
          <T>Library</T>
        </Toggle>
      </ToggleGroup>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Project settings`}
              onClick={() =>
                void navigate({
                  to: "/settings/projects",
                  search: { project: projectKey, machine: undefined },
                })
              }
            />
          }
        >
          <SettingsIcon />
        </TooltipTrigger>
        <TooltipPopup>{gt`Project settings`}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

/** Phones have no room for the views beside the project name, so they take their own row. */
export function ProjectViewTabsRow({
  projectKey,
  active,
}: {
  readonly projectKey: string;
  readonly active: ProjectView;
}) {
  return (
    <div
      data-project-view-tabs-row=""
      className="shrink-0 border-b border-border/60 bg-background pb-2 pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)"
    >
      <ProjectViewTabs projectKey={projectKey} active={active} fullWidth />
    </div>
  );
}

function useProjectKey(environmentId: EnvironmentId, project: EnvironmentProject) {
  const settings = useEnvironmentSettings(environmentId);
  return deriveLogicalProjectKeyFromSettings(project, selectProjectGroupingSettings(settings));
}

/** The coordinator thread is the project home, so its header carries the project's views. */
export function CoordinatorHeaderTabs({
  environmentId,
  project,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
}) {
  const projectKey = useProjectKey(environmentId, project);
  const isPhone = useMediaQuery("max-sm");
  return isPhone ? null : <ProjectViewTabs projectKey={projectKey} active="conversation" />;
}

function CoordinatorTabsRowContent({
  environmentId,
  project,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject;
}) {
  return (
    <ProjectViewTabsRow projectKey={useProjectKey(environmentId, project)} active="conversation" />
  );
}

/** The phone form of CoordinatorHeaderTabs, below the thread header rather than inside it. */
export function CoordinatorTabsRow({
  environmentId,
  project,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: EnvironmentProject | null;
  readonly threadId: ThreadId;
}) {
  const isCoordinator = useIsProjectCoordinator(environmentId, project?.id, threadId);
  const isPhone = useMediaQuery("max-sm");
  return isPhone && isCoordinator && project ? (
    <CoordinatorTabsRowContent environmentId={environmentId} project={project} />
  ) : null;
}
