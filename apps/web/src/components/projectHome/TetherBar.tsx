import { useAtomValue } from "@effect/atom-react";
import { coordinatorThreadIdOf } from "@t3tools/client-runtime/coordinator-thread";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef, ThreadId, ThreadTetherStatus } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useQuietThreadShell } from "~/state/entities";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { threadTetherRead, threadTetherSet } from "~/state/orchestration";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentThread } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { deriveTetherRunSnapshot } from "./TetherBar.logic";

export function TetherBar({
  parentRef,
  threadId,
}: {
  readonly parentRef: ScopedThreadRef;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const environmentId = parentRef.environmentId;
  const notifyThreadId = parentRef.threadId;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const shell = useQuietThreadShell(threadRef);
  const detail = useEnvironmentThread(environmentId, threadId);
  const detailProjection = Option.getOrNull(detail.data);
  const projectId = shell?.projectId ?? detailProjection?.thread.projectId ?? null;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const isCoordinator = coordinatorThreadIdOf(settings, projectId) === notifyThreadId;
  // A coordinator of another project is only shown a tether it actually holds.
  const parentShell = useQuietThreadShell(parentRef);
  const parentDetail = useEnvironmentThread(environmentId, notifyThreadId);
  const parentProjectId =
    parentShell?.projectId ?? Option.getOrNull(parentDetail.data)?.thread.projectId ?? null;
  const isLaunchingCoordinator =
    coordinatorThreadIdOf(settings, parentProjectId) === notifyThreadId;
  const connectedIds = useConnectedEnvironmentIds();
  const isCoarsePointer = useMediaQuery({ pointer: "coarse" });
  const canSetTether = useAtomValue(threadTetherSet.permissionAtom(environmentId));
  const readTether = useAtomQueryRunner(threadTetherRead, {
    refresh: true,
    reportFailure: false,
    reportDefect: false,
  });
  const setTether = useAtomCommand(threadTetherSet, { reportFailure: false });
  const [status, setStatus] = useState<ThreadTetherStatus | null>(null);
  const [mutating, setMutating] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const mounted = useRef(true);

  const connected = connectedIds.includes(environmentId);
  const eligible = (isCoordinator || isLaunchingCoordinator) && notifyThreadId !== threadId;
  const runSnapshot = deriveTetherRunSnapshot({
    runs: detailProjection?.runs ?? null,
    shell,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime so in-flight mutations skip post-unmount state updates and refetches
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useStableCallback(async () => {
    if (!eligible || !connected) return;
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    const result = await readTether(
      {
        environmentId,
        input: {
          childThreadId: threadId,
          notifyThreadId,
        },
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted || !mounted.current) return;
    if (result._tag === "Success") {
      setStatus(result.value);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads coordinator tether status on mount, reconnect, and child run status transitions
  useEffect(() => {
    if (!eligible || !connected) {
      activeRequest.current?.abort();
      return;
    }
    void refresh();
    return () => {
      activeRequest.current?.abort(runSnapshot.signal);
    };
  }, [eligible, connected, runSnapshot.signal, refresh]);

  const handleSetTether = useStableCallback(async (nextTethered: boolean) => {
    if (mutating || !connected || !canSetTether || !eligible) return;
    setMutating(true);
    const result = await setTether({
      environmentId,
      input: {
        childThreadId: threadId,
        notifyThreadId,
        tethered: nextTethered,
      },
    });
    if (!mounted.current) return;
    setMutating(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: nextTethered ? gt`Could not tether thread` : gt`Could not detach thread`,
            ...(error instanceof Error ? { description: error.message } : {}),
          }),
        );
      }
      await refresh();
      return;
    }
    setStatus(result.value);
    await refresh();
  });

  const holdsTether = status?.tethered === true && status.reportsToThreadId === notifyThreadId;
  if (!eligible || status === null || (!isCoordinator && !holdsTether)) return null;

  // Both sizes already give touch pointers a 44px hit area; micro's text is too small for them.
  const actionButtonSize = isCoarsePointer ? "xs" : "micro";

  return (
    <div
      role="region"
      aria-label={gt`Coordinator tether`}
      className="flex min-h-8 shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1 text-xs pointer-coarse:min-h-11"
    >
      {status.tethered ? (
        <>
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-2xs text-foreground pointer-coarse:py-1 pointer-coarse:text-xs">
            <span className="truncate">
              <T>Tethered to coordinator · reports every run</T>
            </span>
          </span>
          {canSetTether ? (
            <Button
              variant="ghost-muted"
              size={actionButtonSize}
              disabled={mutating || !connected}
              onClick={() => void handleSetTether(false)}
            >
              <T context="verb, stops waking the coordinator when this thread finishes">Detach</T>
            </Button>
          ) : null}
        </>
      ) : (
        <>
          <span className="min-w-0 truncate text-2xs text-muted-foreground pointer-coarse:text-xs">
            {status.reportsToThreadId === undefined ? (
              <T>Not tethered</T>
            ) : (
              <T>Reports to another coordinator</T>
            )}
          </span>
          {canSetTether ? (
            <Button
              variant="ghost-muted"
              size={actionButtonSize}
              disabled={mutating || !connected}
              onClick={() => void handleSetTether(true)}
            >
              <T>Tether to coordinator</T>
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
