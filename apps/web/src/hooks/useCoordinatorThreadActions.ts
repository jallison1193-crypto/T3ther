import {
  buildCoordinatorPatch,
  coordinatorThreadIdOf,
} from "@t3tools/client-runtime/coordinator-thread";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";

import { type M, msg, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment } from "../state/environments";
import { readProject } from "../state/entities";
import { useProjectGroupUpdate } from "./useProjectGroupUpdate";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

function failureToast(title: string, error: unknown, m: M) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: error instanceof Error ? error.message : m(msg("An error occurred.")),
    }),
  );
}

export function readCoordinatorMenuState(thread: {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null | undefined;
}): { readonly supported: boolean; readonly isCoordinator: boolean } {
  const serverConfig = readEnvironment(thread.environmentId)?.serverConfig ?? null;
  const supported =
    thread.projectId != null &&
    serverConfig?.environment.capabilities.projectSettingsOverrides === true &&
    appAtomRegistry.get(serverEnvironment.updateSettings.permissionAtom(thread.environmentId));
  const isCoordinator =
    coordinatorThreadIdOf(serverConfig?.settings, thread.projectId) === thread.id;
  return { supported, isCoordinator };
}

export function usePinCoordinatorProject() {
  const m = useMessages();
  const { updateProjectGroup, canOrganizeProjectGroup } = useProjectGroupUpdate();
  return async (environmentId: EnvironmentId, projectId: ProjectId) => {
    const project = readProject(scopeProjectRef(environmentId, projectId));
    if (project === null || project.pinnedAt != null) return;
    const members = [{ id: projectId, environmentId, environmentLabel: null }];
    if (
      !canOrganizeProjectGroup(members) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    await updateProjectGroup(members, { pinned: true }, m(msg("Failed to pin project")));
  };
}

export function useCoordinatorThreadActions() {
  const m = useMessages();
  const pinCoordinatorProject = usePinCoordinatorProject();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });

  const updateCoordinator = async (
    threadRef: ScopedThreadRef,
    projectId: ProjectId | null | undefined,
    targetThreadId: ThreadId | null,
  ) => {
    if (!projectId) return;
    const settings = readEnvironment(threadRef.environmentId)?.serverConfig?.settings;
    if (!settings) {
      failureToast(
        "Failed to update coordinator thread",
        new Error("Server settings are not loaded yet."),
        m,
      );
      return;
    }
    const patch = buildCoordinatorPatch(settings, projectId, targetThreadId);
    const result = await updateSettings({
      environmentId: threadRef.environmentId,
      input: { patch },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        failureToast("Failed to update coordinator thread", squashAtomCommandFailure(result), m);
      }
      return;
    }
    if (targetThreadId !== null) {
      await pinCoordinatorProject(threadRef.environmentId, projectId);
    }
  };

  return {
    makeCoordinatorThread: (threadRef: ScopedThreadRef, projectId: ProjectId | null | undefined) =>
      updateCoordinator(threadRef, projectId, threadRef.threadId),
    removeCoordinatorThread: (
      threadRef: ScopedThreadRef,
      projectId: ProjectId | null | undefined,
    ) => updateCoordinator(threadRef, projectId, null),
  };
}
